# Microservices Internship Assignment

A small microservices system with two backend services and an API Gateway.
`user-service` and `notification-service` never call each other over HTTP —
they communicate exclusively through **NATS JetStream**, an asynchronous
message broker.

## Architecture

```mermaid
flowchart LR
    Client -->|HTTPS| Gateway[API Gateway :3000]
    Gateway -->|REST, JWT verified| UserSvc[User Service :3001]
    Gateway -->|REST, JWT verified| NotifSvc[Notification Service :3002]
    UserSvc -->|Prisma| DB[(PostgreSQL)]
    UserSvc -->|publish user.created| NATS[(NATS JetStream)]
    NATS -->|durable consumer, ack/nak| NotifSvc
```

**Request path (synchronous, via gateway):**
`Client -> API Gateway -> user-service` (register/login) or
`Client -> API Gateway -> notification-service` (list notifications).

**Event path (asynchronous, no REST/WebSocket involved):**
`user-service` publishes a `user.created` event to a JetStream stream after
committing the new user row. `notification-service` runs a durable pull
consumer on that stream and processes events independently — it doesn't
know user-service exists as an HTTP endpoint, and vice versa.

### Why NATS JetStream (not plain NATS pub/sub)

Plain NATS pub/sub is fire-and-forget: if a subscriber is offline, it
misses the message. JetStream adds a persistence layer on top:

- Events are written to disk on the broker and survive a restart.
- `notification-service` uses a **durable, explicit-ack consumer** — if it
  crashes mid-processing, the event is redelivered (`max_deliver: 5`,
  `ack_wait: 30s`) instead of lost.
- Publishing uses a deduplication `msgID` (`user.created.<userId>`) so a
  retried publish from `user-service` doesn't create a duplicate event.

### Why an API Gateway

- Single public entry point; downstream services are not exposed directly
  in production (in this repo their ports are published too, for easy
  local testing/debugging).
- Centralizes JWT verification, CORS, rate limiting, and security headers
  (`@fastify/helmet`) so each backend service doesn't reimplement them.

## Services

| Service | Port | Responsibility |
|---|---|---|
| `api-gateway` | 3000 | Public entry point. Auth, rate limiting, request routing. |
| `user-service` | 3001 | Owns user accounts (Postgres via Prisma). Issues JWTs. Publishes `user.created`. |
| `notification-service` | 3002 | Consumes `user.created` from NATS, dispatches (simulated) welcome notifications. |

## Prerequisites

- Node.js 20+
- Docker + Docker Compose (recommended — runs Postgres, NATS, and all
  three services for you)

## Quick start (Docker Compose)

```bash
git clone <this-repo>
cd microservices-internship
docker compose up --build
```

This starts Postgres, NATS (with JetStream + auth enabled), and all three
services. `user-service` runs `prisma migrate deploy` automatically on
container start.

Check everything is up:

```bash
curl http://localhost:3000/health
```

## Running locally without Docker (for development)

You'll still need Postgres and NATS running somewhere (Docker is the
easiest way to get just those two):

```bash
docker compose up postgres nats
```

Then, in three separate terminals:

```bash
cd services/user-service
cp .env.example .env    # edit if your local Postgres/NATS differ
npm install
npx prisma migrate dev --name init
npm run dev
```

```bash
cd services/notification-service
cp .env.example .env
npm install
npm run dev
```

```bash
cd services/api-gateway
cp .env.example .env
npm install
npm run dev
```

> **Important:** `JWT_SECRET` in `user-service/.env` and
> `api-gateway/.env` must be identical — the gateway verifies tokens that
> user-service signs. In production, prefer asymmetric signing (RS256)
> so only user-service holds the private key and the gateway only needs
> the public key.

## API Documentation

All client traffic goes through the gateway at `http://localhost:3000`.

### `POST /api/auth/register`

Creates a user and (asynchronously) triggers a welcome notification.

Request:
```json
{ "name": "Ada Lovelace", "email": "ada@example.com", "password": "supersecret1" }
```

Response `201`:
```json
{ "id": "…uuid…", "name": "Ada Lovelace", "email": "ada@example.com" }
```

`400` on validation failure, `409` if the email is already registered.

### `POST /api/auth/login`

Request:
```json
{ "email": "ada@example.com", "password": "supersecret1" }
```

Response `200`:
```json
{ "token": "<jwt>" }
```

`401` on invalid credentials.

### `GET /api/users/me` (protected)

Header: `Authorization: Bearer <jwt>`

Response `200`:
```json
{ "id": "…uuid…", "name": "Ada Lovelace", "email": "ada@example.com", "createdAt": "…" }
```

### `GET /api/notifications` (protected)

Header: `Authorization: Bearer <jwt>`

Returns notifications recorded by `notification-service` as it consumes
`user.created` events — useful for confirming the async flow worked:

```json
[
  {
    "id": 1,
    "userId": "…uuid…",
    "channel": "email",
    "message": "Welcome, Ada Lovelace! Your account has been created.",
    "sentAt": "…"
  }
]
```

### `GET /health`

Gateway liveness plus a best-effort check of both downstream services.

## End-to-end test

```bash
# 1. Register — this publishes a user.created event behind the scenes
curl -X POST http://localhost:3000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Ada Lovelace","email":"ada@example.com","password":"supersecret1"}'

# 2. Log in
TOKEN=$(curl -s -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"ada@example.com","password":"supersecret1"}' | jq -r .token)

# 3. Fetch your own profile (protected route)
curl http://localhost:3000/api/users/me -H "Authorization: Bearer $TOKEN"

# 4. Confirm notification-service received and processed the event
curl http://localhost:3000/api/notifications -H "Authorization: Bearer $TOKEN"
```

## Security notes

- Passwords are hashed with `bcrypt` (cost factor 12), never stored or
  logged in plaintext.
- Auth uses short-lived JWTs (default 1h), verified at the gateway before
  any protected request reaches a downstream service.
- NATS requires a username/password (`nats/nats-server.conf`) — the
  broker rejects unauthenticated connections. The config file has TLS
  settings commented out and ready to enable for production.
- All secrets (DB credentials, JWT secret, NATS credentials) are read
  from environment variables / `.env` files, never hardcoded. `.env` is
  git-ignored in every service; only `.env.example` is committed.
- The gateway applies rate limiting (`@fastify/rate-limit`) and standard
  security headers (`@fastify/helmet`) to every request.

## Reliability notes (message delivery)

- JetStream persists events to disk — a broker restart doesn't lose
  unconsumed messages.
- `notification-service`'s consumer is **durable**: reconnecting after a
  crash resumes from where it left off instead of re-subscribing from
  "now" and skipping missed events.
- Explicit ack/nak: a message is only removed from the consumer's
  pending set once `notification-service` finishes processing it. A
  thrown error triggers `nak()` and redelivery (up to 5 attempts).
- Publish uses a per-user dedup ID so a retried publish (e.g. after a
  network blip) doesn't create a duplicate event downstream.

## Possible extensions (not implemented, noted for completeness)

- Asymmetric JWT (RS256) instead of a shared secret between services.
- Dead-letter stream for events that exhaust `max_deliver`.
- Persist `notification-service`'s send log in its own database instead
  of in-memory.
- mTLS between services instead of gateway-only auth.
