import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify from 'fastify';
import { touch } from './activity.js';
import { authRoutes } from './auth.js';
import { config } from './config.js';
import { pool } from './db.js';
import { AppError, registerErrorHandling } from './errors.js';
import { evalRoutes } from './eval.js';
import { orderRoutes } from './orders/routes.js';
import { paymentRoutes } from './payments/routes.js';
import { redis } from './redis.js';
import { riderRoutes } from './riders/routes.js';
import { supportRoutes } from './support/routes.js';
import { closeBus } from './tracking/bus.js';
import { trackingRoutes } from './tracking/routes.js';

export async function buildApp({ logger = true } = {}) {
  // Never write a ?token= value into the logs
  const req = (r: any) => ({ method: r.method, url: r.url.replace(/([?&]token=)[^&]+/, '$1***'), ip: r.ip });
  // Trust only that many proxies in front of us, so a client cannot fake its IP address
  const trustProxy = config.trustProxy ? (_address: string, hop: number) => hop < config.trustProxy : false;
  const app = Fastify({ logger: logger && { level: config.logLevel, serializers: { req } }, trustProxy });

  await app.register(swagger, {
    openapi: {
      info: { title: 'Tomato Live API', version: '0.1.0' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  await app.register(jwt, { secret: config.jwtSecret, sign: { expiresIn: '7d' } });
  registerErrorHandling(app);
  await app.register(rateLimit, {
    global: false,
    redis,
    errorResponseBuilder: (_request, context) =>
      new AppError(429, 'RATE_LIMITED', `Too many requests. Try again in ${context.after}.`),
  });
  app.addHook('onClose', async () => closeBus());

  // /ping touches no database: hosts and uptime monitors can call it all day
  app.addHook('onRequest', async (request) => {
    if (request.url !== '/ping') touch();
  });

  await app.register(authRoutes);
  await app.register(orderRoutes);
  await app.register(paymentRoutes);
  await app.register(riderRoutes);
  await app.register(trackingRoutes);
  await app.register(supportRoutes);
  app.get('/ping', async () => ({ status: 'ok' }));
  app.get('/', { schema: { hide: true } }, async (_request, reply) => reply.redirect('/docs'));
  if (config.enableEval) await app.register(evalRoutes);

  app.get('/health', async () => {
    await pool.query('SELECT 1');
    await redis.ping();
    return { status: 'ok' };
  });

  return app;
}
