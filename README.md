# Tomato Live

Order dispatch and live tracking backend for a food delivery service.
Node.js, TypeScript, Fastify, PostgreSQL, Redis, BullMQ. API docs at `/docs`.

## Setup

Needs Node.js 22.9+ and Docker.

```bash
docker run -d --name tomato-pg -e POSTGRES_PASSWORD=devpass -e POSTGRES_DB=tomato -p 5432:5432 postgres:17
docker run -d --name tomato-redis -p 6379:6379 redis:7
cp .env.example .env      # fill in JWT_SECRET, ADMIN_PASSWORD and, for AI answers, LLM_API_KEY
npm install
npm start                 # http://localhost:3000/docs
```

| Command | What it does |
| --- | --- |
| `npm test` | Integration tests (stop `npm start` first) |
| `npm run simulate -- 300 100` | 300 orders, 100 moving riders, checks double assignment and capacity |
| `npm run smoke -- <url>` | Checks every main feature on a running server |
| `npm run pay -- <order_id> <amount>` | Sends a signed payment webhook locally |
| `npm run check:llm` | Checks the model key |

Set `BASE_URL` to run the simulator against a deployed server.

## Test logins

Created when `SEED_DEMO=true` (on for the live demo). Password for all: `demo-pass-123`.

| Role | Email |
| --- | --- |
| Customer | customer@demo.example.com |
| Restaurant | restaurant@demo.example.com |
| Rider | rider@demo.example.com |
| Admin | admin@demo.example.com |

Log in with `POST /api/auth/login`, then send `Authorization: Bearer <token>`.
With `ENABLE_EVAL=true`, `POST /api/eval/actors` also creates fresh test users.

## Feature status

| Requirement | Status |
| --- | --- |
| M1 Auth, roles, validation, one error format | Done |
| M2 State machine, cancellation, idempotent creation | Done |
| M3 Rider locations (Redis GEO), offline after 60 s | Done |
| M4 Dispatch with 30 s offers, safe in parallel | Done |
| M5 Live tracking (SSE) with ETA | Done, ETA is a straight-line estimate |
| M6 Signed, idempotent payment webhook | Done |
| M7 AI support through tool calls, delay reasons | Done |
| G1 Race tests, G2 simulator | Done |
| Bonus: batching, surge-aware assignment, rate limiting | Done |
| Frontend | Not built (optional) |

## API

Errors always look like `{"error": {"code", "message", "details?"}}`.

| Route | Who |
| --- | --- |
| `POST /api/auth/register`, `POST /api/auth/login` | anyone |
| `POST /api/orders` (header `Idempotency-Key`) body `{restaurant_id, items?, total?, drop?}` | customer |
| `GET /api/orders/:id` | the order's customer, restaurant, rider, or admin |
| `POST /api/orders/:id/status` body `{status, prep_time_mins?}` | by role |
| `GET /api/orders/:id/track` | the customer, or admin |
| `POST /api/riders/:id/location` body `{lat, lng}` | that rider |
| `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept` | that rider |
| `GET /api/riders/:id/route` | that rider |
| `POST /api/payments/webhook` | signed with `X-Signature` |
| `POST /api/support/ask` body `{question, order_id?}` | customer, admin |
| `GET /api/admin/delays`, `GET /api/admin/surge` | admin |

Order flow: `PLACED > ACCEPTED > READY > PICKED_UP > DELIVERED`.
Cancel: customer while PLACED; restaurant while PLACED or ACCEPTED; admin until PICKED_UP.

## Live tracking channel (SSE)

`GET /api/orders/:id/track` with a bearer token, or `?token=` for browser `EventSource`.

| Event | Data |
| --- | --- |
| `snapshot` | `status`, `rider_id`, `location`, `eta`, `minutes` |
| `status` | `status`, `rider_id`, `payment_status` |
| `location` | `rider_id`, `lat`, `lng`, `at` |
| `eta` | `eta`, `minutes` |

Every event has `type` and `order_id`. The stream closes after DELIVERED or CANCELLED.

## AI support tools

`get_order`, `get_timeline`, `get_rider_position`, `get_eta`.

## AI usage log

| Stage | AI used (Claude) | My part |
| --- | --- | --- |
| Requirements and design | Drafted the SRS, design and UML diagrams from the brief | Provided the brief and asked for each document |
| Code | Wrote the code in steps: auth, orders, dispatch, tracking, support, deployment | Added each step to the repository and ran it |
| Tests | Wrote the tests, simulator and live checker | Ran them, including the 300-order load test, on my laptop |
| Debugging | Diagnosed errors from my terminal output (PATH, port clash, hidden test error) | Ran the fixes |
| Setup and deployment | Gave step-by-step guidance | Installed tools, created the accounts and keys, deployed |

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design and trade-offs.
