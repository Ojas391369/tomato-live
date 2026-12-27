# Architecture

One deployable with clear modules. PostgreSQL decides who owns what; Redis holds fast, disposable data.

## Diagram

```mermaid
flowchart LR
  C[Customer, restaurant, rider] -->|REST| API[API]
  P[Payment provider] -->|signed webhook| API
  API --> PG[(PostgreSQL)]
  API -->|location pings| R[(Redis)]
  API -->|jobs| R
  R -->|jobs| W[Dispatch worker and sweeper]
  W --> PG
  W --> R
  R -->|pub/sub| SSE[SSE gateway]
  SSE -->|status, location, ETA| C
  API -->|tool calls| LLM[Language model]
```

| Folder | Job |
| --- | --- |
| `src/orders` | Creation, idempotency, state machine |
| `src/dispatch` | Offers, accept, expiry, batching, queue, sweeper |
| `src/riders` | Location store and rider routes |
| `src/tracking` | SSE, pub/sub, ETA, route planning |
| `src/payments` | Signature check and webhook |
| `src/support` | Order facts, delay rules, model tool loop |

## Data model

```mermaid
erDiagram
  users ||--o| riders : "is"
  users ||--o{ orders : "places or prepares"
  riders ||--o{ orders : "delivers"
  orders ||--o{ offers : "has"
  riders ||--o{ offers : "receives"
  orders ||--o{ order_events : "records"
  orders ||--o{ payment_events : "paid by"
  orders ||--o| idempotency_keys : "created with"
  users { uuid id PK
    text role
    text email UK
    text password_hash }
  riders { uuid user_id PK
    int capacity
    int load }
  orders { uuid id PK
    uuid rider_id FK
    text status
    text payment_status
    bigint total }
  offers { uuid id PK
    text status
    timestamptz expires_at }
  order_events { bigint id PK
    text type
    timestamptz at }
  payment_events { text event_id PK
    bigint amount }
  idempotency_keys { uuid customer_id PK
    text key PK
    text request_hash }
```

Redis keys: `riders:geo` (positions), `riders:seen` (last ping), BullMQ queue, `order:{id}` and `rider:{id}` channels.

## Preventing double assignment

1. Offer, accept, expiry and cancel first lock the order row (`SELECT ... FOR UPDATE`).
2. A slot is taken with `UPDATE riders SET load = load + 1 WHERE load < capacity`. Pending offers count.
3. Unique partial indexes allow one PENDING and one ACCEPTED offer per order.
4. A queue job only says "look at this order", so duplicate or lost jobs are harmless.

**Accept after timeout:** the accept requires a PENDING offer with `expires_at > now()`, so it returns
`409 OFFER_EXPIRED` even if the expiry job has not run.

## Location writes and scaling

A ping is one Redis pipeline (GEOADD, last-seen time, publish) with no database write.
Next steps at higher load: keys per city or geohash cell, Redis Cluster, and separate API, worker and
gateway processes. The gateway already receives updates through pub/sub.

## Trade-offs

| Choice | Why | Cost |
| --- | --- | --- |
| Database row locks, not Redis locks | One source of truth, no lock expiry problems | More database work per offer |
| Reserve capacity when offering | An accept can never exceed capacity | A slot is held for up to 30 s |
| Sweeper polls every 3 s | Recovers lost jobs simply | Small delay for waiting orders |
| Sweeper pauses after 10 quiet minutes | Lets a free database sleep | Waiting orders resume on the next request |
| SSE, not WebSocket | Updates only go to the customer | No messages from the client |
| Batching can prefer a rider who is not the nearest | One route for two close orders | Only within 2 km |
| Straight-line ETA | No paid maps API | Ignores roads and traffic |
| Repeated event ID returns 200 | Providers retry; retries must be harmless | Stale or forged requests get 4xx |
| Client may send `total` | The brief has no menu | Not safe for real money |
| Public demo logins, including admin | Reviewers can test every role | Demo data only |

## Known limits

- A rider who goes offline after accepting is not replaced automatically.
- Free hosting is small; a cold start can take about a minute.
