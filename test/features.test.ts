// Live tracking, support, batching and rate limits, over a real HTTP server.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { migrate, pool } from '../src/db.js';
import { dispatch } from '../src/dispatch/offers.js';
import { closeQueue } from '../src/dispatch/queue.js';
import { sign } from '../src/payments/signature.js';
import { redis } from '../src/redis.js';

test('tracking, support, batching and rate limits', { timeout: 60_000 }, async (t) => {
  config.queueName = `dispatch-test-${randomUUID()}`;
  config.llm.apiKey = '';
  config.batching = true;

  // A stand-in for the model: asks for one tool, then replies with `modelReply`
  let modelReply = '';
  let signatureReturned = false;
  const model = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const { messages } = JSON.parse(body);
      const asked = messages.find((m: any) => m.tool_calls);
      if (asked) signatureReturned = asked.tool_calls[0].extra_content.google.thought_signature === 'sig';
      const message = asked
        ? { role: 'assistant', content: modelReply }
        : {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'c1',
                type: 'function',
                function: { name: 'get_order', arguments: '{}' },
                extra_content: { google: { thought_signature: 'sig' } },
              },
            ],
          };
      response.end(JSON.stringify({ choices: [{ message }] }));
    });
  });

  let app: Awaited<ReturnType<typeof buildApp>>;
  const made: string[] = [];
  t.after(async () => {
    await pool.query(
      'UPDATE riders SET load = 0 WHERE user_id IN (SELECT rider_id FROM offers WHERE order_id = ANY($1::uuid[]))',
      [made],
    );
    await pool.query(`UPDATE offers SET status = 'CANCELLED' WHERE order_id = ANY($1::uuid[])`, [made]);
    await pool.query(`UPDATE orders SET status = 'CANCELLED' WHERE id = ANY($1::uuid[])`, [made]);
    model.close();
    await closeQueue();
    await app?.close();
    await pool.end();
    redis.disconnect();
  });
  await migrate();
  app = await buildApp({ logger: false });
  const base = await app.listen({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));

  const call = async (actor: any, method: string, url: string, payload?: object, headers = {}) => {
    const response = await fetch(base + url, {
      method,
      headers: {
        authorization: `Bearer ${actor.token}`,
        ...(payload ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: payload && JSON.stringify(payload),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };

  async function scenario(riderCount: number) {
    const near = { lat: Math.random() * 100 - 50, lng: Math.random() * 300 - 150 };
    const actors = (
      await call({}, 'POST', '/api/eval/actors', { riders: riderCount, restaurants: 1, customers: 2, near }, { authorization: '' })
    ).body;
    const [customer, stranger] = actors.customers;
    const [restaurant] = actors.restaurants;
    const ping = (rider: any, km: number) =>
      call(rider, 'POST', `/api/riders/${rider.id}/location`, { lat: near.lat + km / 111, lng: near.lng });
    const move = (actor: any, id: string, status: string) =>
      call(actor, 'POST', `/api/orders/${id}/status`, { status });
    const ready = async () => {
      const order = (
        await call(customer, 'POST', '/api/orders', { restaurant_id: restaurant.id, total: 100 }, {
          'idempotency-key': randomUUID(),
        })
      ).body;
      made.push(order.id);
      const body = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { order_id: order.id, amount: 100 } });
      await fetch(`${base}/api/payments/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-signature': sign(config.webhookSecret, body) },
        body,
      });
      for (const status of ['ACCEPTED', 'READY']) assert.equal((await move(restaurant, order.id, status)).status, 200);
      return order.id as string;
    };
    const offers = async (rider: any) => (await call(rider, 'GET', `/api/riders/${rider.id}/offers`)).body.offers;
    return { riders: actors.riders, customer, stranger, ping, move, ready, offers };
  }

  await t.test('a subscriber sees snapshot, assignment, location, ETA and delivery', async () => {
    const s = await scenario(1);
    const [rider] = s.riders;
    await s.ping(rider, 1);
    const orderId = await s.ready();

    assert.equal((await call(s.stranger, 'GET', `/api/orders/${orderId}/track`)).status, 403);
    const response = await fetch(`${base}/api/orders/${orderId}/track?token=${s.customer.token}`);
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let seen = '';
    const until = async (pattern: RegExp) => {
      while (!pattern.test(seen)) {
        const { value, done } = await reader.read();
        assert.ok(!done, `stream ended before ${pattern}`);
        seen += value;
      }
    };

    await until(/event: snapshot/);
    await dispatch(orderId);
    const [offer] = await s.offers(rider);
    await call(rider, 'POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`);
    await until(new RegExp(`event: status\ndata: .*"rider_id":"${rider.id}"`));
    await new Promise((done) => setTimeout(done, 300));
    await s.ping(rider, 0.5);
    await until(/event: location[\s\S]*event: eta\ndata: .*"minutes":\d+/);
    await s.move(rider, orderId, 'PICKED_UP');
    await s.move(rider, orderId, 'DELIVERED');
    await until(/"status":"DELIVERED"/);
    assert.equal((await reader.read()).done, true);
  });

  await t.test('support is grounded, with or without the model', async () => {
    const s = await scenario(0);
    const orderId = await s.ready();
    const ask = async () =>
      (await call(s.customer, 'POST', '/api/support/ask', { order_id: orderId, question: 'Where is my order?' })).body;

    const plain = await ask();
    assert.equal(plain.source, 'template');
    assert.match(plain.answer, /status READY/);

    config.llm = { apiKey: 'test', model: 'fake', baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}` };
    modelReply = 'Your order is READY and waiting for a rider.';
    const good = await ask();
    assert.equal(good.source, 'llm');
    assert.deepEqual(good.tools_used, ['get_order']);
    assert.ok(signatureReturned);

    modelReply = 'Good news, your order has been delivered (status DELIVERED).';
    const invented = await ask();
    assert.equal(invented.source, 'template');
    assert.match(invented.answer, /status READY/);
    config.llm.apiKey = '';

    assert.equal(
      (await call(s.stranger, 'POST', '/api/support/ask', { order_id: orderId, question: 'Where?' })).status,
      403,
    );

    await pool.query(`UPDATE orders SET promised_at = now() - interval '1 minute' WHERE id = $1`, [orderId]);
    assert.equal((await ask()).delay_reason, 'NO_RIDER_AVAILABLE');
    const login = await call({}, 'POST', '/api/auth/login', { email: config.adminEmail, password: config.adminPassword }, {
      authorization: '',
      'x-forwarded-for': '10.0.0.1',
    });
    if (login.status === 200) {
      const delays = (await call(login.body, 'GET', '/api/admin/delays')).body.delays;
      assert.ok(delays.some((d: any) => d.order_id === orderId && d.reason === 'NO_RIDER_AVAILABLE'));
      assert.equal(typeof (await call(login.body, 'GET', '/api/admin/surge')).body.surge, 'boolean');
    }
  });

  await t.test('a second order on the same route goes to the same rider', async () => {
    const s = await scenario(2);
    const [first, second] = s.riders;
    await s.ping(first, 0.5);
    await s.ping(second, 1);
    await dispatch(await s.ready());
    assert.equal((await s.offers(first)).length, 1);
    await s.ping(first, 1.5); // now farther away than the second rider
    await dispatch(await s.ready());
    assert.equal((await s.offers(first)).length, 2);
    assert.equal((await s.offers(second)).length, 0);
  });

  await t.test('too many logins are refused', async () => {
    const remoteAddress = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1`;
    let last;
    for (let i = 0; i <= config.authLimit; i++) {
      last = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress,
        payload: { email: 'nobody@example.com', password: 'x' },
      });
    }
    assert.equal(last!.statusCode, 429);
    assert.equal(last!.json().error.code, 'RATE_LIMITED');
  });
});
