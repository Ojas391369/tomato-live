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

## Done so far

- Orders with idempotent creation, status rules and signed payment webhook

- Register, login, JWT roles and one error format
- Database schema
- `POST /api/eval/actors` (when `ENABLE_EVAL=true`)
- `GET /health`
