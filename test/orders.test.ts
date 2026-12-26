import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { migrate, pool } from '../src/db.js';
import { closeQueue } from '../src/dispatch/queue.js';
import { sign } from '../src/payments/signature.js';
import { redis } from '../src/redis.js';

test('orders, status rules, idempotency and payments', async (t) => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  config.queueName = `dispatch-test-${randomUUID()}`;
  t.after(async () => {
    await closeQueue();
    await app?.close();
    await pool.end();
    redis.disconnect();
  });
  await migrate();
  app = await buildApp({ logger: false });

  const actors = (
    await app.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: { riders: 1, restaurants: 1, customers: 1, near: { lat: 26.9, lng: 75.8 } },
    })
  ).json();
  const [rider] = actors.riders;
  const [restaurant] = actors.restaurants;
  const [customer] = actors.customers;
  const auth = (actor: { token: string }) => ({ authorization: `Bearer ${actor.token}` });

  const create = (key: string, total = 500) =>
    app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { ...auth(customer), 'idempotency-key': key },
      payload: { restaurant_id: restaurant.id, total },
    });
  const move = (actor: { token: string }, orderId: string, status: string) =>
    app.inject({ method: 'POST', url: `/api/orders/${orderId}/status`, headers: auth(actor), payload: { status } });
  const webhook = (orderId: string, amount: number, eventId: string, secret = config.webhookSecret, ageSeconds = 0) => {
    const body = JSON.stringify({ id: eventId, type: 'payment.succeeded', data: { order_id: orderId, amount } });
    const time = Math.floor(Date.now() / 1000) - ageSeconds;
    return app.inject({
      method: 'POST',
      url: '/api/payments/webhook',
      headers: { 'content-type': 'application/json', 'x-signature': sign(secret, body, time) },
      payload: body,
    });
  };

  await t.test('20 parallel requests with one key make one order', async () => {
    const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 20 }, () => create(key)));
    assert.deepEqual([...new Set(responses.map((r) => r.statusCode))], [201]);
    assert.equal(new Set(responses.map((r) => r.json().id)).size, 1);
    assert.equal((await create(key, 999)).json().error.code, 'IDEMPOTENCY_CONFLICT');
  });

  await t.test('payment gate, webhook security and the full status path', async () => {
    const order = (await create(randomUUID())).json();
    assert.equal(order.status, 'PLACED');
    assert.equal((await move(restaurant, order.id, 'ACCEPTED')).json().error.code, 'UNPAID');

    assert.equal((await webhook(order.id, 500, 'evt_forged', 'wrong-secret')).statusCode, 401);
    assert.equal((await webhook(order.id, 500, 'evt_old', config.webhookSecret, 600)).statusCode, 400);
    assert.equal((await webhook(order.id, 1, `evt_${randomUUID()}`)).statusCode, 422);
    const eventId = `evt_${randomUUID()}`;
    assert.equal((await webhook(order.id, 500, eventId)).statusCode, 200);
    assert.equal((await webhook(order.id, 500, eventId)).json().duplicate, true);

    assert.equal((await move(restaurant, order.id, 'DELIVERED')).statusCode, 409);
    assert.equal((await move(restaurant, order.id, 'ACCEPTED')).statusCode, 200);
    assert.equal((await move(customer, order.id, 'CANCELLED')).statusCode, 403);
    assert.equal((await move(restaurant, order.id, 'READY')).statusCode, 200);

    // Dispatch has its own tests, so assign the rider by hand here
    await pool.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [order.id, rider.id]);
    await pool.query('UPDATE riders SET load = 1 WHERE user_id = $1', [rider.id]);
    assert.equal((await move(rider, order.id, 'PICKED_UP')).statusCode, 200);
    assert.equal((await move(rider, order.id, 'DELIVERED')).json().status, 'DELIVERED');
    const { rows } = await pool.query('SELECT load FROM riders WHERE user_id = $1', [rider.id]);
    assert.equal(rows[0].load, 0);
  });

  await t.test('cancelling a paid order flags a refund', async () => {
    const order = (await create(randomUUID())).json();
    await webhook(order.id, 500, `evt_${randomUUID()}`);
    assert.equal((await move(customer, order.id, 'CANCELLED')).json().refund_due, true);
    assert.equal((await move(restaurant, order.id, 'ACCEPTED')).statusCode, 409);
  });
});
