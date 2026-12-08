import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/api/app.js';
import { closeDb } from '../src/shared/db.js';
import { closeRedis } from '../src/shared/redis.js';

/**
 * The global error handler must keep the status code Fastify and its plugins attach to client
 * errors. It previously turned every non-AppError/ZodError into a 500, so rate-limited callers
 * got 500 INTERNAL_ERROR instead of 429 and malformed JSON got 500 instead of 400.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  app.get('/__test/boom', async () => {
    throw new Error('internal detail that must not leak');
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await Promise.all([closeDb(), closeRedis()]);
});

describe('error handler', () => {
  it('returns 429 RATE_LIMITED once an anonymous caller exceeds the standard tier', async () => {
    // Unique documentation-range IP so this bucket is not shared with other tests.
    const remoteAddress = `198.51.100.${Math.floor(Math.random() * 250) + 1}`;
    for (let i = 0; i < 100; i++) {
      const ok = await app.inject({ method: 'GET', url: '/health', remoteAddress });
      expect(ok.statusCode).toBe(200);
    }

    const limited = await app.inject({ method: 'GET', url: '/health', remoteAddress });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: 'RATE_LIMITED' });
    expect(limited.headers['retry-after']).toBeDefined();
  });

  it('returns 400 BAD_REQUEST for a malformed JSON body', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/scan',
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'BAD_REQUEST' });
  });

  it('still returns a generic 500 for unexpected errors without leaking details', async () => {
    const res = await app.inject({ method: 'GET', url: '/__test/boom' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'INTERNAL_ERROR', message: 'Something went wrong' });
  });
});
