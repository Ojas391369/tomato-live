# Tomato Live

Order dispatch and live tracking backend.

## Run locally

Needs Node.js 22.9 or later and Docker.

```bash
docker start tomato-pg tomato-redis
cp .env.example .env   # only if you have no .env; then fill in the empty values
npm install
npm test
npm start
```

API docs: http://localhost:3000/docs

## Orders and payments

1. `POST /api/orders` (customer token and `Idempotency-Key` header): `{"restaurant_id": "..."}`; optional `items`, `total`, `drop`.
2. Pay it with the signed webhook. Locally: `npm run pay -- <order_id> <amount>` while the server runs.
3. `POST /api/orders/:id/status`: `{"status": "ACCEPTED", "prep_time_mins": 15}`, then `READY`.

Assumptions: a missing `total` is summed from items or defaults to 10000; a repeated webhook event returns 200 with no effect.

## Riders and dispatch

- `POST /api/riders/:id/location` every 5 s; riders silent for 60 s are offline.
- `GET /api/riders/:id/offers`, then `POST /api/riders/:id/offers/:offerId/accept` within 30 s.
- A queue worker makes the offers. A sweeper every 3 s recovers lost jobs and retries waiting orders.

**No double assignment:** offer, accept, expiry and cancel all lock the order row first; a slot is taken with a conditional update; unique indexes allow one pending and one accepted offer per order.

Load test, with `npm start` running in another window: `npm run simulate -- 300 100`.
Stop the server before `npm test`.

## Done so far

- Rider locations, dispatch, offers and race tests

- Orders with idempotent creation, status rules and signed payment webhook

- Register, login, JWT roles and one error format
- Database schema
- `POST /api/eval/actors` (when `ENABLE_EVAL=true`)
- `GET /health`
