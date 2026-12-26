import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify';

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

// Every error leaves the API as { error: { code, message, details? } }
function send(reply: FastifyReply, status: number, code: string, message: string, details?: unknown) {
  return reply.status(status).send({ error: { code, message, details } });
}

export function registerErrorHandling(app: FastifyInstance) {
  app.setErrorHandler((error: FastifyError | AppError, request, reply) => {
    if (error instanceof AppError) return send(reply, error.status, error.code, error.message);
    if (error.validation) return send(reply, 400, 'VALIDATION_ERROR', error.message, error.validation);
    const status = error.statusCode ?? 500;
    if (status < 500) return send(reply, status, 'BAD_REQUEST', error.message);
    request.log.error(error);
    return send(reply, 500, 'INTERNAL', 'Something went wrong');
  });
  app.setNotFoundHandler((_request, reply) => send(reply, 404, 'NOT_FOUND', 'Route not found'));
}
