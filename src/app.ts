import jwt from '@fastify/jwt';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify from 'fastify';
import { authRoutes } from './auth.js';
import { config } from './config.js';
import { pool } from './db.js';
import { registerErrorHandling } from './errors.js';
import { evalRoutes } from './eval.js';
import { orderRoutes } from './orders/routes.js';
import { paymentRoutes } from './payments/routes.js';
import { redis } from './redis.js';
import { riderRoutes } from './riders/routes.js';

export async function buildApp({ logger = true } = {}) {
  const app = Fastify({ logger });

  await app.register(swagger, {
    openapi: {
      info: { title: 'Tomato Live API', version: '0.1.0' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  await app.register(jwt, { secret: config.jwtSecret, sign: { expiresIn: '7d' } });
  registerErrorHandling(app);

  await app.register(authRoutes);
  await app.register(orderRoutes);
  await app.register(paymentRoutes);
  await app.register(riderRoutes);
  if (config.enableEval) await app.register(evalRoutes);

  app.get('/health', async () => {
    await pool.query('SELECT 1');
    await redis.ping();
    return { status: 'ok' };
  });

  return app;
}
