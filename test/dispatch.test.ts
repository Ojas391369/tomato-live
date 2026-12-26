// Integration tests that try to break dispatch. Stop `npm start` before running them.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { migrate, pool } from '../src/db.js';
import { dispatch } from '../src/dispatch/offers.js';
import { closeQueue } from '../src/dispatch/queue.js';
import { startWorker } from '../src/dispatch/worker.js';
import { sign } from '../src/payments/signature.js';
import { redis } from '../src/redis.js';

test('dispatch is safe under races', { timeout: 60_000 }, async (t) => {
  config.queueName = `dispatch-test-${randomUUID()}`;
  config.offerSeconds = 2;
  config.sweepSeconds = 1;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let stopWorker: (() => Promise<void>) | undefined;
  const made: string[] = [];
  t.after(async () => {
    await stopWorker?.();
    await cancel(made);
    await closeQueue();
    await app?.close();
    await pool.end();
    redis.disconnect();
  });
  await migrate();
  app = await buildApp({ logger: false });

  const call = async (actor: any, method: 'GET' | 'POST', url: string, payload?: object, headers = {}) => {
    const response = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${actor.token}`, ...headers },
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };

  const cancel = async (orderIds: string[]) => {
    await pool.query(
      'UPDATE riders SET load = 0 WHERE user_id IN (SELECT rider_id FROM offers WHERE order_id = ANY($1::uuid[]))',
      [orderIds],
    );
    await pool.query(`UPDATE offers SET status = 'CANCELLED' WHERE order_id = ANY($1::uuid[])`, [orderIds]);
    await pool.query(`UPDATE orders SET status = 'CANCELLED' WHERE id = ANY($1::uuid[])`, [orderIds]);
  };

  /** Riders about 1, 2, 3... km from a restaurant in a random place, and orders that are READY. */
  async function scenario(riderCount: number, orderCount: number, capacity = 2) {
    const near = { lat: Math.random() * 100 - 50, lng: Math.random() * 300 - 150 };
    const actors = (
      await app.inject({
        method: 'POST',
        url: '/api/eval/actors',
        payload: { riders: riderCount, restaurants: 1, customers: 1, near, rider_capacity: capacity },
      })
    ).json();
    const ping = (rider: any, i: number) =>
      call(rider, 'POST', `/api/riders/${rider.id}/location`, { lat: near.lat + 0.01 * (i + 1), lng: near.lng });
    for (const [i, rider] of actors.riders.entries()) assert.equal((await ping(rider, i)).status, 204);

    const [customer] = actors.customers;
    const [restaurant] = actors.restaurants;
    const orders: string[] = [];
    for (let i = 0; i < orderCount; i++) {
      const order = (
        await call(customer, 'POST', '/api/orders', { restaurant_id: restaurant.id, total: 100 }, {
          'idempotency-key': randomUUID(),
        })
      ).body;
      const body = JSON.stringify({
        id: `evt_${randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: order.id, amount: 100 },
      });
      await app.inject({
        method: 'POST',
        url: '/api/payments/webhook',
        headers: { 'content-type': 'application/json', 'x-signature': sign(config.webhookSecret, body) },
        payload: body,
      });
      for (const status of ['ACCEPTED', 'READY']) {
        assert.equal((await call(restaurant, 'POST', `/api/orders/${order.id}/status`, { status })).status, 200);
      }
      orders.push(order.id);
      made.push(order.id);
    }
    return { riders: actors.riders, orders, ping };
  }

  const load = async (riderId: string) =>
    (await pool.query('SELECT load FROM riders WHERE user_id = $1', [riderId])).rows[0].load as number;
  const offersFor = async (rider: any) => (await call(rider, 'GET', `/api/riders/${rider.id}/offers`)).body.offers;
  const accept = (rider: any, offerId: string) =>
    call(rider, 'POST', `/api/riders/${rider.id}/offers/${offerId}/accept`, undefined, {
      'content-type': 'application/json',
    });
  const waitForOffer = async (rider: any) => {
    for (let i = 0; i < 80; i++) {
      const [offer] = await offersFor(rider);
      if (offer) return offer.offer_id as string;
      await sleep(100);
    }
    throw new Error('No offer arrived');
  };

  await t.test('20 parallel dispatches of one order make one offer', async () => {
    const { orders } = await scenario(5, 1);
    const results = await Promise.all(Array.from({ length: 20 }, () => dispatch(orders[0])));
    assert.equal(results.filter(Boolean).length, 1);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM offers WHERE order_id = $1', [orders[0]]);
    assert.equal(rows[0].n, 1);
    await cancel(orders);
  });

  await t.test('10 orders, one rider with capacity 2: only 2 are offered', async () => {
    const { riders, orders } = await scenario(1, 10);
    const results = await Promise.all(orders.map((id) => dispatch(id)));
    assert.equal(results.filter(Boolean).length, 2);
    const offers = await offersFor(riders[0]);
    const accepted = await Promise.all(
      offers.flatMap((o: any) => Array.from({ length: 5 }, () => accept(riders[0], o.offer_id))),
    );
    assert.deepEqual([...new Set(accepted.map((r) => r.status))], [200]);
    assert.equal(await load(riders[0].id), 2);
    await cancel(orders);
  });

  await t.test('a silent rider gets no offer, and no rider can act as another', async () => {
    const { riders, orders, ping } = await scenario(2, 1);
    const [first, second] = riders;
    for (const rider of riders) await redis.zadd('riders:seen', Date.now() - 61_000, rider.id);
    assert.equal(await dispatch(orders[0]), null);
    await ping(first, 0);
    assert.ok(await dispatch(orders[0]));
    const [offer] = await offersFor(first);
    assert.equal((await accept(second, offer.offer_id)).status, 404);
    assert.equal((await call(second, 'GET', `/api/riders/${first.id}/offers`)).status, 403);
    await cancel(orders);
  });

  await t.test('an ignored offer moves on, a late accept fails, delivery frees the slot', async () => {
    stopWorker = startWorker();
    const { riders, orders } = await scenario(2, 1);
    const [near, far] = riders;
    const firstOffer = await waitForOffer(near);
    const secondOffer = await waitForOffer(far); // near never answers
    assert.equal((await accept(near, firstOffer)).body.error.code, 'OFFER_EXPIRED');
    assert.equal((await accept(far, secondOffer)).status, 200);
    assert.equal(await load(near.id), 0);
    assert.equal(await load(far.id), 1);
    for (const status of ['PICKED_UP', 'DELIVERED']) {
      assert.equal((await call(far, 'POST', `/api/orders/${orders[0]}/status`, { status })).status, 200);
    }
    assert.equal(await load(far.id), 0);
  });
});
