// Load test against a running server:  npm run simulate -- [orders] [riders]
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../src/config.js';
import { sign } from '../src/payments/signature.js';

const ORDERS = Number(process.argv[2] ?? 200);
const RIDERS = Number(process.argv[3] ?? 100);
const CAPACITY = 2;
const BASE = process.env.BASE_URL?.replace(/\/$/, '') ?? `http://localhost:${config.port}`;
const near = { lat: Math.random() * 100 - 50, lng: Math.random() * 300 - 150 };

async function api(method: string, path: string, token: string, body?: object | string, extra = {}) {
  const response = await fetch(BASE + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}), ...extra },
    body: typeof body === 'string' ? body : body && JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const actors = (
  await api('POST', '/api/eval/actors', '', {
    riders: RIDERS,
    restaurants: 10,
    customers: 10,
    near,
    rider_capacity: CAPACITY,
  })
).body;

const winners = new Map<string, Set<string>>(); // order -> riders whose accept succeeded
let delivered = 0;
let maxCarried = 0;
let finished = false;

async function ride(rider: { id: string; token: string }) {
  const position = { lat: near.lat + (Math.random() - 0.5) * 0.04, lng: near.lng + (Math.random() - 0.5) * 0.04 };
  let carried = 0;
  let lastPing = 0;
  while (!finished) {
    if (Date.now() - lastPing >= 5000) {
      position.lat += (Math.random() - 0.5) * 0.001;
      await api('POST', `/api/riders/${rider.id}/location`, rider.token, position);
      lastPing = Date.now();
    }
    const { offers } = (await api('GET', `/api/riders/${rider.id}/offers`, rider.token)).body;
    for (const offer of offers) {
      if (Math.random() < 0.05) continue; // some offers are ignored on purpose
      const accepted = await api('POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, rider.token);
      if (accepted.status !== 200) continue;
      winners.set(offer.order_id, (winners.get(offer.order_id) ?? new Set()).add(rider.id));
      maxCarried = Math.max(maxCarried, ++carried);
      void (async () => {
        await sleep(1000 + Math.random() * 3000);
        const move = (status: string) =>
          api('POST', `/api/orders/${offer.order_id}/status`, rider.token, { status });
        await move('PICKED_UP');
        await sleep(1000);
        carried--; // counted down before the call, which frees the slot on the server
        if ((await move('DELIVERED')).status === 200) delivered++;
      })();
    }
    await sleep(1000);
  }
}

async function placeOrder(i: number) {
  const restaurant = actors.restaurants[i % 10];
  const customer = actors.customers[i % 10];
  const order = (
    await api('POST', '/api/orders', customer.token, { restaurant_id: restaurant.id, total: 100 }, {
      'idempotency-key': randomUUID(),
    })
  ).body;
  const payment = JSON.stringify({
    id: `evt_${randomUUID()}`,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: 100 },
  });
  await api('POST', '/api/payments/webhook', '', payment, {
    'x-signature': sign(config.webhookSecret, payment),
  });
  for (const status of ['ACCEPTED', 'READY']) {
    await api('POST', `/api/orders/${order.id}/status`, restaurant.token, { status });
  }
}

const started = Date.now();
const riding = actors.riders.map(ride);
await sleep(2000);
for (let i = 0; i < ORDERS; i++) {
  void placeOrder(i);
  await sleep(100); // 10 new orders a second
}
while (delivered < ORDERS && Date.now() - started < 180_000) await sleep(1000);
finished = true;
await Promise.all(riding);

const doubles = [...winners.values()].filter((riders) => riders.size > 1).length;
console.log(`Delivered ${delivered} of ${ORDERS} in ${Math.round((Date.now() - started) / 1000)} s`);
console.log(`Orders given to two riders: ${doubles}`);
console.log(`Most orders one rider carried: ${maxCarried} (capacity ${CAPACITY})`);
process.exit(delivered === ORDERS && !doubles && maxCarried <= CAPACITY ? 0 : 1);
