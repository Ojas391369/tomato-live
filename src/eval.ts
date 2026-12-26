import type { FastifyInstance } from 'fastify';
import { tx } from './db.js';
import { createUser, type Role } from './users.js';

interface Body {
  riders: number;
  restaurants: number;
  customers: number;
  near: { lat: number; lng: number };
  rider_capacity?: number;
}

const count = { type: 'integer', minimum: 0, maximum: 1000 } as const;

/** Test hook for the automated tests. Registered only when ENABLE_EVAL=true. */
export async function evalRoutes(app: FastifyInstance) {
  app.post<{ Body: Body }>(
    '/api/eval/actors',
    {
      schema: {
        tags: ['eval'],
        body: {
          type: 'object',
          required: ['riders', 'restaurants', 'customers', 'near'],
          properties: {
            riders: count,
            restaurants: count,
            customers: count,
            near: {
              type: 'object',
              required: ['lat', 'lng'],
              properties: { lat: { type: 'number' }, lng: { type: 'number' } },
            },
            rider_capacity: { type: 'integer', minimum: 1, maximum: 10 },
          },
        },
      },
    },
    async (request) => {
      const { near, rider_capacity: capacity = 2 } = request.body;
      const spread = () => (Math.random() - 0.5) * 0.01; // within about 500 m

      return tx(async (db) => {
        const make = async (role: Role, n: number) => {
          const actors: { id: string; token: string }[] = [];
          for (let i = 0; i < n; i++) {
            const id = await createUser(db, { role, capacity, lat: near.lat + spread(), lng: near.lng + spread() });
            actors.push({ id, token: app.jwt.sign({ sub: id, role }) });
          }
          return actors;
        };
        const riders = await make('rider', request.body.riders);
        return {
          riders: riders.map((rider) => ({ ...rider, capacity })),
          restaurants: await make('restaurant', request.body.restaurants),
          customers: await make('customer', request.body.customers),
        };
      });
    },
  );
}
