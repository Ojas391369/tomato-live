import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { tx } from '../db.js';
import { AppError } from '../errors.js';
import { logEvent } from '../orders/model.js';
import { publishOrder } from '../tracking/bus.js';
import { verifySignature } from './signature.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parse(rawBody: Buffer) {
  try {
    const event = JSON.parse(rawBody.toString('utf8'));
    if (typeof event.id === 'string' && event.id && typeof event.type === 'string') return event;
  } catch {
    // reported below
  }
  throw new AppError(400, 'VALIDATION_ERROR', 'Body must be JSON with id and type');
}

export async function paymentRoutes(app: FastifyInstance) {
  // The signature covers the exact bytes, so keep the body unparsed (this plugin only)
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

  app.post(
    '/api/payments/webhook',
    {
      schema: {
        tags: ['payments'],
        description: 'Signed by the provider with X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>',
      },
    },
    async (request) => {
      const raw = (request.body as Buffer | undefined) ?? Buffer.alloc(0);
      verifySignature(config.webhookSecret, raw, request.headers['x-signature']);

      const event = parse(raw);
      if (event.type !== 'payment.succeeded') return { received: true, ignored: true };
      const { order_id: orderId, amount } = event.data ?? {};
      if (!UUID.test(orderId) || !Number.isSafeInteger(amount)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'data.order_id and data.amount are required');
      }

      let paid: Parameters<typeof publishOrder>[0] | undefined;
      const result = await tx(async (db) => {
        const order = (await db.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
        if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');

        // The primary key on event_id makes a replayed event do nothing
        const saved = await db.query(
          'INSERT INTO payment_events (event_id, order_id, amount) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [event.id, orderId, amount],
        );
        if (saved.rowCount === 0) return { received: true, duplicate: true };

        // Throwing rolls the whole transaction back, including the saved event
        if (amount !== Number(order.total)) {
          throw new AppError(422, 'AMOUNT_MISMATCH', 'Amount does not equal the order total');
        }
        const updated = await db.query(
          `UPDATE orders SET payment_status = 'PAID', refund_due = (status = 'CANCELLED') WHERE id = $1 RETURNING *`,
          [orderId],
        );
        paid = updated.rows[0];
        await logEvent(db, orderId, 'PAID');
        return { received: true };
      });
      if (paid) publishOrder(paid);
      return result;
    },
  );
}
