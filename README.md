# Tomato Live

Backend for food order dispatch and live tracking. Node.js, TypeScript, Fastify, PostgreSQL, Redis, BullMQ.

API docs are served at `/docs`.

## Run locally

Needs Node.js 22.9+ and Docker.

```bash
docker start tomato-pg tomato-redis
cp .env.example .env    # only if you have no .env, then fill in the empty values
npm install
npm test                # stop `npm start` first
npm start               # http://localhost:3000/docs
npm run simulate -- 300 100    # load test, in a second terminal
npm run check:llm              # checks the model key
```

## Architecture

One deployable: REST API, queue worker, sweeper and SSE gateway.
PostgreSQL decides who owns what. Redis holds rider positions, the queue and pub/sub.

## API

Errors always look like `{"error": {"code", "message", "details?"}}`.

| Route | Who |
| --- | --- |
| `POST /api/auth/register`, `POST /api/auth/login` | anyone |
| `POST /api/orders` (with `Idempotency-Key`) | customer |
| `GET /api/orders/:id` | the order's customer, restaurant, rider, or admin |
| `POST /api/orders/:id/status` | restaurant, rider, customer (cancel), admin |
| `GET /api/orders/:id/track` | the customer, or admin |
| `POST /api/riders/:id/location` | that rider |
| `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept` | that rider |
| `GET /api/riders/:id/route` | that rider |
| `POST /api/payments/webhook` | signed with `X-Signature` |
| `POST /api/support/ask` | customer, admin |
| `GET /api/admin/delays`, `GET /api/admin/surge` | admin |
| `POST /api/eval/actors` | only when `ENABLE_EVAL=true` |

Order flow: `PLACED > ACCEPTED > READY > PICKED_UP > DELIVERED`. Cancel: customer while PLACED; restaurant while PLACED or ACCEPTED; admin until PICKED_UP.

## Live tracking channel (SSE)

`GET /api/orders/:id/track` with `Authorization: Bearer <token>`, or `?token=` for browser `EventSource`.

| Event | Data |
| --- | --- |
| `snapshot` | `status`, `rider_id`, `location`, `eta`, `minutes` |
| `status` | `status`, `rider_id`, `payment_status` |
| `location` | `rider_id`, `lat`, `lng`, `at` |
| `eta` | `eta`, `minutes` |

Every event also carries `type` and `order_id`. The stream closes after DELIVERED or CANCELLED.
ETA is straight-line distance x 1.3 at 18 km/h, plus remaining preparation time.

## How double assignment is prevented

- Offer, accept, expiry and cancel all lock the order row first, so they run one at a time.
- Capacity is taken with `UPDATE riders SET load = load + 1 WHERE load < capacity`. Pending offers count.
- Unique indexes allow one pending and one accepted offer per order.
- The queue only says "look at this order", so duplicate or lost jobs are harmless.

A rider who accepts after 30 seconds gets `409 OFFER_EXPIRED`, even if the expiry job has not run yet.

## Location writes

A ping is one Redis pipeline (GEOADD, last-seen time, publish) with no database write.
Riders silent for 60 s are offline. To scale further, split the keys by city or cell.

## AI support

The server checks ownership, then gives the model read-only tools bound to that order.
An answer that claims any other status is replaced by a template built from the database.
Delay reasons are decided by code. Without `LLM_API_KEY` the template is always used.

## Bonus features

- **Batching:** a second order with a close pickup and drop goes to the rider already heading there.
- **Surge:** when waiting orders exceed free slots, batching distances widen and the oldest orders go first.
- **Rate limiting:** 20/min per IP on register and login, 600/min per customer on orders, 30/min on support.

## Assumptions

- The brief gives no order body, so `restaurant_id` is required; `items`, `total` and `drop` are optional.
- A client-sent `total` is trusted. A real system would price items from a menu.
- Payment unlocks acceptance; the restaurant still accepts the order.
- A repeated webhook event returns 200 and changes nothing. Forged or stale ones are rejected.

## Known limits

- A rider who goes offline after accepting is not automatically replaced.
- Free hosting sleeps when idle, which pauses the sweeper until the next request.

## Deploy (Render)

New > Blueprint > this repository. Enter `ADMIN_PASSWORD` and `LLM_API_KEY` when asked.
Free services sleep after 15 minutes idle, and the free database expires after 30 days.
