import type { FastifyInstance } from 'fastify';
import { requireRole } from '../auth.js';
import { pool } from '../db.js';
import { AppError } from '../errors.js';
import { riderPosition } from '../riders/location.js';
import { orderChannel, riderChannel, subscribe } from './bus.js';
import { estimate } from './eta.js';

const finished = (status: string) => status === 'DELIVERED' || status === 'CANCELLED';
const load = async (id: string) => (await pool.query('SELECT * FROM orders WHERE id = $1', [id])).rows[0];

export async function trackingRoutes(app: FastifyInstance) {
  const open = new Set<() => void>();
  app.addHook('preClose', async () => open.forEach((end) => end()));

  app.get<{ Params: { id: string }; Querystring: { token?: string } }>(
    '/api/orders/:id/track',
    {
      onRequest: [
        // Browsers' EventSource cannot set headers, so ?token= is accepted too
        async (request) => {
          const { token } = request.query as { token?: string };
          if (token && !request.headers.authorization) request.headers.authorization = `Bearer ${token}`;
        },
        requireRole('customer', 'admin'),
      ],
      schema: {
        tags: ['tracking'],
        description: 'Server-Sent Events: snapshot, status, location and eta',
        security: [{ bearer: [] }],
        params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } },
        querystring: { type: 'object', properties: { token: { type: 'string' } } },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const order = await load(id);
      if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (request.user.role !== 'admin' && order.customer_id !== request.user.sub) {
        throw new AppError(403, 'FORBIDDEN', 'This is not your order');
      }

      reply.hijack();
      const stream = reply.raw;
      stream.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });

      let closed = false;
      let riderId: string | null = null;
      let leaveOrder: (() => void) | undefined;
      let leaveRider: (() => void) | undefined;
      let chain: Promise<unknown> = Promise.resolve();
      // One piece of work at a time, so events keep their order
      const run = (work: () => unknown) => {
        chain = chain.then(() => (closed ? undefined : work())).catch((error) => request.log.error(error));
      };
      const send = (type: string, data: object) => {
        if (!closed) stream.write(`event: ${type}\ndata: ${JSON.stringify({ type, order_id: id, ...data })}\n\n`);
      };
      const sendEta = async () => {
        const result = await estimate(id);
        if (result) send('eta', result);
      };
      const end = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        leaveOrder?.();
        leaveRider?.();
        open.delete(end);
        stream.end();
      };
      const follow = async (next: string | null) => {
        if (next === riderId) return;
        riderId = next;
        leaveRider?.();
        leaveRider = undefined;
        if (!next) return;
        const leave = await subscribe(riderChannel(next), (point) =>
          run(async () => {
            send('location', { rider_id: next, ...point });
            await sendEta();
          }),
        );
        if (closed) leave();
        else leaveRider = leave;
      };

      open.add(end);
      stream.on('close', end);
      const timer = setInterval(
        () =>
          run(async () => {
            stream.write(': heartbeat\n\n');
            await sendEta();
          }),
        10_000,
      );

      // Subscribe before reading the snapshot, so no change can slip between them
      run(async () => {
        const leave = await subscribe(orderChannel(id), (change) =>
          run(async () => {
            send('status', change);
            if (finished(change.status)) return end();
            await follow(change.rider_id);
            await sendEta();
          }),
        );
        if (closed) return leave();
        leaveOrder = leave;
        const now = await load(id);
        send('snapshot', {
          status: now.status,
          rider_id: now.rider_id,
          location: now.rider_id ? await riderPosition(now.rider_id) : null,
          ...(await estimate(id)),
        });
        if (finished(now.status)) return end();
        await follow(now.rider_id);
      });
    },
  );
}
