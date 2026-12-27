import bcrypt from 'bcryptjs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from './config.js';
import { pool, tx } from './db.js';
import { AppError } from './errors.js';
import { createUser, type Role } from './users.js';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string; role: Role };
    user: { sub: string; role: Role };
  }
}

/** Use as onRequest. With no roles listed, any logged-in user is allowed. */
export const requireRole = (...roles: Role[]) => async (request: FastifyRequest) => {
  try {
    await request.jwtVerify();
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid token');
  }
  if (roles.length && !roles.includes(request.user.role)) {
    throw new AppError(403, 'FORBIDDEN', 'Your role cannot do this');
  }
};

const email = { type: 'string', format: 'email', maxLength: 200 } as const;
// Slows down password guessing and mass sign-ups, counted per IP address
const limited = () => ({ rateLimit: { max: config.authLimit, timeWindow: '1 minute' } });

export async function authRoutes(app: FastifyInstance) {
  app.post<{ Body: { email: string; password: string; role: Role; capacity?: number; lat?: number; lng?: number } }>(
    '/api/auth/register',
    {
      config: limited(),
      schema: {
        tags: ['auth'],
        body: {
          type: 'object',
          required: ['email', 'password', 'role'],
          properties: {
            email,
            password: { type: 'string', minLength: 8, maxLength: 72 },
            role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] },
            capacity: { type: 'integer', minimum: 1, maximum: 10 },
            lat: { type: 'number', minimum: -90, maximum: 90 },
            lng: { type: 'number', minimum: -180, maximum: 180 },
          },
        },
      },
    },
    async (request, reply) => {
      const { password, ...user } = request.body;
      const passwordHash = await bcrypt.hash(password, 10);
      try {
        const id = await tx((db) => createUser(db, { ...user, email: user.email.toLowerCase(), passwordHash }));
        return reply.status(201).send({ id, role: user.role, token: app.jwt.sign({ sub: id, role: user.role }) });
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new AppError(409, 'EMAIL_TAKEN', 'This email is already registered');
        }
        throw error;
      }
    },
  );

  app.post<{ Body: { email: string; password: string } }>(
    '/api/auth/login',
    {
      config: limited(),
      schema: {
        tags: ['auth'],
        body: {
          type: 'object',
          required: ['email', 'password'],
          properties: { email, password: { type: 'string', minLength: 1, maxLength: 72 } },
        },
      },
    },
    async (request) => {
      const { rows } = await pool.query('SELECT id, role, password_hash FROM users WHERE email = $1', [
        request.body.email.toLowerCase(),
      ]);
      const user = rows[0];
      if (!user || !(await bcrypt.compare(request.body.password, user.password_hash))) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Wrong email or password');
      }
      return { id: user.id, role: user.role, token: app.jwt.sign({ sub: user.id, role: user.role }) };
    },
  );

  app.get(
    '/api/me',
    { onRequest: requireRole(), schema: { tags: ['auth'], security: [{ bearer: [] }] } },
    async (request) => ({ id: request.user.sub, role: request.user.role }),
  );
}
