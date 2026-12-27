import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireRole } from '../auth.js';
import { acceptOffer, pendingOffers } from '../dispatch/offers.js';
import { AppError } from '../errors.js';
import { riderRoute } from '../tracking/eta.js';
import { savePing } from './location.js';

const id = { type: 'string', format: 'uuid' } as const;
const params = { type: 'object', properties: { id, offerId: id } } as const;

async function onlySelf(request: FastifyRequest) {
  if ((request.params as { id: string }).id !== request.user.sub) {
    throw new AppError(403, 'FORBIDDEN', 'You can only act as yourself');
  }
}

export async function riderRoutes(app: FastifyInstance) {
  // Accept has no body, so allow an empty one even when the client says it is JSON
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    if (!body) return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(Object.assign(new Error('Body is not valid JSON'), { statusCode: 400 }));
    }
  });

  const base = { onRequest: requireRole('rider'), preHandler: onlySelf };
  const schema = { tags: ['riders'], security: [{ bearer: [] }], params };

  app.post<{ Params: { id: string }; Body: { lat: number; lng: number } }>(
    '/api/riders/:id/location',
    {
      ...base,
      schema: {
        ...schema,
        body: {
          type: 'object',
          required: ['lat', 'lng'],
          properties: {
            lat: { type: 'number', minimum: -85, maximum: 85 },
            lng: { type: 'number', minimum: -180, maximum: 180 },
          },
        },
      },
    },
    async (request, reply) => {
      await savePing(request.params.id, request.body);
      return reply.status(204).send();
    },
  );

  // The stops this rider should visit, in order (two batched orders share one route)
  app.get<{ Params: { id: string } }>('/api/riders/:id/route', { ...base, schema }, async (request) => ({
    stops: await riderRoute(request.params.id),
  }));

  app.get<{ Params: { id: string } }>('/api/riders/:id/offers', { ...base, schema }, async (request) => ({
    offers: await pendingOffers(request.params.id),
  }));

  app.post<{ Params: { id: string; offerId: string } }>(
    '/api/riders/:id/offers/:offerId/accept',
    { ...base, schema },
    async (request) => acceptOffer(request.params.id, request.params.offerId),
  );
}
