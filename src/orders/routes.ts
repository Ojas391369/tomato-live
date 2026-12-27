import type { FastifyInstance } from 'fastify';
import { requireRole } from '../auth.js';
import { config } from '../config.js';
import { pool } from '../db.js';
import { AppError } from '../errors.js';
import { createOrder, type NewOrder } from './create.js';
import { toOrder, type Status } from './model.js';
import { changeStatus, isParty } from './status.js';

const security = [{ bearer: [] }];
const id = { type: 'string', format: 'uuid' } as const;
const params = { type: 'object', properties: { id } } as const;
const point = {
  type: 'object',
  required: ['lat', 'lng'],
  properties: {
    lat: { type: 'number', minimum: -90, maximum: 90 },
    lng: { type: 'number', minimum: -180, maximum: 180 },
  },
} as const;
const STATUSES = ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];

export async function orderRoutes(app: FastifyInstance) {
  app.post<{ Body: NewOrder; Headers: { 'idempotency-key': string } }>(
    '/api/orders',
    {
      onRequest: requireRole('customer'),
      preValidation: async (request) => {
        const body = request.body as any;
        if (body?.restaurantId) body.restaurant_id ??= body.restaurantId;
      },
      config: {
        rateLimit: {
          max: config.orderLimit,
          timeWindow: '1 minute',
          hook: 'preHandler',
          keyGenerator: (request: any) => `order:${request.user.sub}`,
        },
      },
      schema: {
        tags: ['orders'],
        security,
        headers: {
          type: 'object',
          required: ['idempotency-key'],
          properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 200 } },
        },
        body: {
          type: 'object',
          required: ['restaurant_id'],
          properties: {
            restaurant_id: id,
            items: {
              type: 'array',
              maxItems: 100,
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', maxLength: 200 },
                  qty: { type: 'integer', minimum: 1, maximum: 100 },
                  price: { type: 'integer', minimum: 0, maximum: 10_000_000 },
                },
              },
            },
            total: { type: 'integer', minimum: 0, maximum: 1_000_000_000 },
            drop: point,
          },
        },
      },
    },
    async (request, reply) => {
      const order = await createOrder(request.user.sub, request.body, request.headers['idempotency-key']);
      return reply.status(201).send(order);
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/orders/:id',
    { onRequest: requireRole(), schema: { tags: ['orders'], security, params } },
    async (request) => {
      const order = (await pool.query('SELECT * FROM orders WHERE id = $1', [request.params.id])).rows[0];
      if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (!isParty(order, request.user)) throw new AppError(403, 'FORBIDDEN', 'This is not your order');
      return toOrder(order);
    },
  );

  app.post<{ Params: { id: string }; Body: { status: string; prep_time_mins?: number } }>(
    '/api/orders/:id/status',
    {
      onRequest: requireRole(),
      schema: {
        tags: ['orders'],
        security,
        params,
        body: {
          type: 'object',
          required: ['status'],
          properties: {
            status: { type: 'string', description: STATUSES.join(', ') },
            prep_time_mins: { type: 'integer', minimum: 0, maximum: 240 },
          },
        },
      },
    },
    async (request) => {
      const to = request.body.status.toUpperCase();
      if (!STATUSES.includes(to)) {
        throw new AppError(400, 'VALIDATION_ERROR', `status must be one of ${STATUSES.join(', ')}`);
      }
      return changeStatus(request.params.id, to as Status, request.user, request.body.prep_time_mins);
    },
  );
}
