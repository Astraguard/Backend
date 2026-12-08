import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { AppError } from '../../shared/errors.js';
import { childLogger } from '../../shared/logger.js';

const log = childLogger('api:error-handler');

/** Error codes for client errors raised by Fastify itself or its plugins (not by our code). */
const CLIENT_ERROR_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
};

/** Fastify and its plugins (rate-limit, body parser, ...) attach the intended status to the error. */
function clientErrorStatus(err: unknown): number | null {
  const status = (err as { statusCode?: unknown }).statusCode;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : null;
}

/**
 * Every error response has the shape { error: CODE, message }. 4xx errors keep their status
 * (e.g. 429 from @fastify/rate-limit, 400 for malformed JSON) instead of collapsing into a 500;
 * anything else is logged and returned as a generic 500 without internal details.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      reply.status(err.statusCode).send({ error: err.code, message: err.message });
      return;
    }

    if (err instanceof ZodError) {
      reply.status(400).send({ error: 'VALIDATION_ERROR', message: err.issues });
      return;
    }

    const status = clientErrorStatus(err);
    if (status !== null) {
      const message = err instanceof Error ? err.message : 'Request failed';
      reply.status(status).send({ error: CLIENT_ERROR_CODES[status] ?? 'CLIENT_ERROR', message });
      return;
    }

    log.error({ err, path: req.url }, 'unhandled error');
    reply.status(500).send({ error: 'INTERNAL_ERROR', message: 'Something went wrong' });
  });
}
