import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../src/app.js';
import { migrate, pool } from '../src/db.js';
import { redis } from '../src/redis.js';

test('login, roles, errors and test actors', async (t) => {
  // Registered first, so a failed setup still closes connections and prints its error
  let app: Awaited<ReturnType<typeof buildApp>>;
  t.after(async () => {
    await app?.close();
    await pool.end();
    redis.disconnect();
  });
  await migrate();
  app = await buildApp({ logger: false });

  const payload = { email: `u${Date.now()}@example.com`, password: 'test-password', role: 'customer' };
  const register = () => app.inject({ method: 'POST', url: '/api/auth/register', payload });

  const created = await register();
  assert.equal(created.statusCode, 201);
  assert.equal((await register()).json().error.code, 'EMAIL_TAKEN');

  const me = await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${created.json().token}` } });
  assert.equal(me.json().role, 'customer');
  assert.equal((await app.inject({ url: '/api/me' })).statusCode, 401);

  const invalid = await app.inject({ method: 'POST', url: '/api/auth/register', payload: {} });
  assert.equal(invalid.json().error.code, 'VALIDATION_ERROR');

  if (process.env.ENABLE_EVAL === 'true') {
    const actors = await app.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: { riders: 3, restaurants: 1, customers: 2, near: { lat: 26.9, lng: 75.8 }, rider_capacity: 2 },
    });
    assert.equal(actors.json().riders.length, 3);
    assert.equal(actors.json().riders[0].capacity, 2);
    assert.equal(actors.json().customers.length, 2);
  }

  assert.equal((await app.inject({ url: '/health' })).json().status, 'ok');
});
