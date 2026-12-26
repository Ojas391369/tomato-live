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

## Done so far

- Register, login, JWT roles and one error format
- Database schema
- `POST /api/eval/actors` (when `ENABLE_EVAL=true`)
- `GET /health`
