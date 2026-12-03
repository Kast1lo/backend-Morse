# Morse — backend

NestJS API and real-time (WebSocket) server for Morse, a messenger where text is sent character by character as it is typed.

## Requirements

- Node.js 22.12+ (developed on 26)
- Docker with Compose (for PostgreSQL and Redis)

## First run

```bash
cp .env.example .env        # then replace every "change-me" with your own passwords
npm install                 # also generates the Prisma client
npm run infra:up            # starts PostgreSQL and Redis, waits until they are healthy
npm run start:dev           # API on http://localhost:4200/api
```

Postgres creates its users and databases only when its volume is first created. If you change
`POSTGRES_PASSWORD` later, either change it inside the database or reset local data with
`docker compose down -v`.

## Structure

```
src/
  main.ts          starts the server
  app.module.ts    root module: CoreModule + feature modules
  app.setup.ts     HTTP security setup (shared with e2e tests)
  core/            infrastructure: config, database (Prisma), Redis, health checks
  modules/         Morse features, one folder per feature (see modules/README.md)
test/              e2e tests against the real app, Postgres and Redis
prisma/            database schema and migrations
```

## Scripts

| Script | What it does |
|---|---|
| `npm run infra:up` / `infra:down` | Start / stop PostgreSQL and Redis (data is kept in Docker volumes) |
| `npm run start:dev` | API with reload on change |
| `npm test` | Unit tests |
| `npm run test:e2e` | End-to-end tests against the real Postgres and Redis (database `morse_test`) |
| `npm run test:all` | Both |
| `npm run lint` | oxlint with type information |
| `npm run prisma:migrate` | Create and apply a migration from `prisma/schema.prisma` |

## Endpoints

| Path | Purpose |
|---|---|
| `GET /api/health/live` | The process is up |
| `GET /api/health/ready` | PostgreSQL and Redis answer (503 otherwise) |
| `/api/docs` | Swagger UI (not served in production) |

## Security baseline

Set up in `src/app.setup.ts`, shared by `main.ts` and the e2e tests:

- Configuration is validated at startup (`src/config/env.validation.ts`): the app refuses to start with missing or unsafe values, such as a wildcard CORS origin or http origins in production.
- Helmet security headers, no `X-Powered-By`.
- CORS limited to the origins listed in `CORS_ORIGINS`.
- Global validation: unknown fields are rejected, types are enforced.
- Body size limit (`BODY_LIMIT`, 100 kB by default).
- Global rate limiting; `TRUST_PROXY` controls whether `X-Forwarded-For` is believed (0 locally, 1 behind Dokploy).
- Internal errors and dependency failures are never sent to the client; credentials and query strings are kept out of logs.
- Postgres and Redis listen on 127.0.0.1 only and require passwords.
