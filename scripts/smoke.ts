// Checks a running server from outside:  npm run smoke -- https://your-app.onrender.com
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { sign } from '../src/payments/signature.js';

const BASE = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const SECRET = 'whsec_aiopen_r2_test';
const near = { lat: Math.random() * 100 - 50, lng: Math.random() * 300 - 150 };
let failed = 0;

function check(name: string, ok: boolean, detail: unknown = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  -> ${JSON.stringify(detail)}`}`);
}

async function api(method: string, path: string, token = '', body?: object | string, headers = {}) {
  const response = await fetch(BASE + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: typeof body === 'string' ? body : body && JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') ? JSON.parse(text) : text };
}

check('server is up', (await api('GET', '/ping')).status === 200);
check('API docs load', (await api('GET', '/docs/json')).status === 200);
for (const role of ['customer', 'restaurant', 'rider', 'admin']) {
  const login = await api('POST', '/api/auth/login', '', { email: `${role}@demo.example.com`, password: 'demo-pass-123' });
  check(`demo login: ${role}`, login.body.role === role, login.body);
}

const actors = await api('POST', '/api/eval/actors', '', { riders: 2, restaurants: 1, customers: 1, near });
check('test actors are created', actors.status === 200, actors.body);
const { riders, restaurants, customers } = actors.body;
const [customer] = customers;
const [restaurant] = restaurants;
const ping = () =>
  Promise.all(riders.map((r: any) => api('POST', `/api/riders/${r.id}/location`, r.token, near)));
await ping();

const key = randomUUID();
const create = () =>
  api('POST', '/api/orders', customer.token, { restaurant_id: restaurant.id, total: 500 }, { 'idempotency-key': key });
const order = (await create()).body;
check('order is created', order.status === 'PLACED', order);
check('same key gives the same order', (await create()).body.id === order.id);
const move = (actor: any, status: string) => api('POST', `/api/orders/${order.id}/status`, actor.token, { status });
check('unpaid order cannot be accepted', (await move(restaurant, 'ACCEPTED')).status === 409);

const event = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { order_id: order.id, amount: 500 } });
const pay = (secret: string) => api('POST', '/api/payments/webhook', '', event, { 'x-signature': sign(secret, event) });
check('forged payment is rejected', (await pay('wrong')).status === 401);
check('signed payment is accepted', (await pay(SECRET)).status === 200);
check('restaurant accepts', (await move(restaurant, 'ACCEPTED')).status === 200);

const stream = await fetch(`${BASE}/api/orders/${order.id}/track`, {
  headers: { authorization: `Bearer ${customer.token}` },
  signal: AbortSignal.timeout(60_000),
});
let events = '';
void (async () => {
  for await (const chunk of stream.body!) events += Buffer.from(chunk).toString();
})().catch(() => {});

check('restaurant marks it ready', (await move(restaurant, 'READY')).status === 200);
let rider: any;
let offer: any;
for (let i = 0; i < 20 && !offer; i++) {
  await sleep(500);
  for (const r of riders) {
    const [found] = (await api('GET', `/api/riders/${r.id}/offers`, r.token)).body.offers;
    if (found) [rider, offer] = [r, found];
  }
}
check('a rider receives an offer within 10 s', Boolean(offer));
if (offer) {
  const accepted = await api('POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, rider.token);
  check('rider accepts', accepted.status === 200, accepted.body);
  await sleep(1000);
  await ping();
  await sleep(1500);
  check('live location and ETA arrive', events.includes('event: location') && events.includes('event: eta'), events);

  const support = (await api('POST', '/api/support/ask', customer.token, { order_id: order.id, question: 'Where is my order?' })).body;
  check('support answers with the real status', support.answer?.includes('READY'), support);
  check('support used the AI model (not the template)', support.source === 'llm', support.source);
  console.log(`      answer: ${support.answer}`);

  await move(rider, 'PICKED_UP');
  check('order is delivered', (await move(rider, 'DELIVERED')).body.status === 'DELIVERED');
}
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
