import type { FastifyInstance } from 'fastify';
import { requireRole } from '../auth.js';
import { config } from '../config.js';
import { pool } from '../db.js';
import { surgeState } from '../dispatch/batching.js';
import { AppError } from '../errors.js';
import { isGrounded, orderFacts, templateAnswer } from './facts.js';
import { askModel } from './llm.js';

const security = [{ bearer: [] }];

export async function supportRoutes(app: FastifyInstance) {
  app.post<{ Body: { question: string; order_id?: string } }>(
    '/api/support/ask',
    {
      onRequest: requireRole('customer', 'admin'),
      preValidation: async (request) => {
        const body = request.body as any;
        if (body?.orderId) body.order_id ??= body.orderId;
      },
      config: {
        rateLimit: {
          max: config.supportLimit,
          timeWindow: '1 minute',
          hook: 'preHandler',
          keyGenerator: (request: any) => `support:${request.user.sub}`,
        },
      },
      schema: {
        tags: ['support'],
        security,
        body: {
          type: 'object',
          required: ['question'],
          properties: {
            question: { type: 'string', minLength: 1, maxLength: 500 },
            order_id: { type: 'string', format: 'uuid', description: 'Defaults to your latest order' },
          },
        },
      },
    },
    async (request) => {
      const { question, order_id } = request.body;
      const { sub, role } = request.user;
      const { rows } = order_id
        ? await pool.query('SELECT id, customer_id FROM orders WHERE id = $1', [order_id])
        : await pool.query('SELECT id, customer_id FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 1', [sub]);
      const order = rows[0];
      if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (role !== 'admin' && order.customer_id !== sub) throw new AppError(403, 'FORBIDDEN', 'This is not your order');

      // Ownership is checked above and the tools are bound to this order: the model cannot ask for another
      const facts = await orderFacts(order.id);
      const { status } = facts.get_order;
      const toolsUsed: string[] = [];
      let answer: string | null = null;
      try {
        answer = await askModel(question, (name) => {
          toolsUsed.push(name);
          return Object.hasOwn(facts, name) ? facts[name as keyof typeof facts] : undefined;
        });
      } catch (error) {
        request.log.warn((error as Error).message);
      }
      const fromModel = answer !== null && isGrounded(answer, status);
      return {
        order_id: order.id,
        status,
        answer: fromModel ? answer : templateAnswer(facts),
        source: fromModel ? 'llm' : 'template',
        tools_used: toolsUsed,
        late: facts.get_eta.late,
        delay_reason: facts.get_eta.delay_reason,
        facts,
      };
    },
  );

  const admin = { onRequest: requireRole('admin'), schema: { tags: ['ops'], security } };

  app.get('/api/admin/delays', admin, async () => {
    const { rows } = await pool.query(
      `(SELECT id FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED') AND promised_at < now()
        ORDER BY promised_at DESC LIMIT 100)
       UNION
       (SELECT o.id FROM orders o JOIN order_events e ON e.order_id = o.id AND e.type = 'DELIVERED'
        WHERE e.at > o.promised_at AND e.at > now() - interval '1 day' LIMIT 100)`,
    );
    const delays = [];
    const byReason: Record<string, number> = {};
    for (const { id } of rows) {
      const facts = await orderFacts(id);
      const reason = facts.get_eta.delay_reason;
      byReason[reason] = (byReason[reason] ?? 0) + 1;
      delays.push({ order_id: id, status: facts.get_order.status, reason, promised_at: facts.get_order.promised_at });
    }
    return { delays, by_reason: byReason };
  });

  app.get('/api/admin/surge', admin, async () => surgeState());
}
