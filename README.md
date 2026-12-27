# KRIKBUZZ LIVE

**The Cricket Fan Arena** — Don’t just watch the game. Play every ball.

A cricket fan platform in development for the AccioJob India AI Open Hackathon. The current phase provides a responsive cricket fan UI prototype with fictional match fixtures. The API provides health and readiness endpoints and optional MongoDB connectivity.

## Preview

The Match Hub displays a photographic stadium hero and a clearly labelled simulated match. 

![Match Hub desktop](docs/screenshots/home-desktop.png)

## Stack

React, TypeScript, Vite, Tailwind CSS, Lucide, Express, Mongoose, Pino, Zod, npm workspaces and Vitest. See [ARCHITECTURE.md](ARCHITECTURE.md) for boundaries and planned services.

## Local setup

Install Node.js 22.13 or newer and npm. The project was developed with Node 24.14.1 and npm 11.11.0.

```sh
npm ci
cp .env.example .env
npm run dev
```

Open http://localhost:5173. The API listens at http://localhost:5001. The Vite development server proxies /api requests to the API. Stop both processes with Ctrl+C.

## MongoDB Atlas

1. Create an Atlas project and a database deployment.
2. Create a database user for the application and allow your current IP in the project network access settings.
3. In the deployment’s Connect dialog, choose the driver connection option and copy the connection string.
4. Replace the username and password placeholders, select a database name, and set MONGODB_URI in your local .env. URL-encode special characters in credentials.
5. Run `npm run db:check` to verify a ping. Start the API and visit /api/ready to check runtime readiness.

The API can start without a URI. In that case /api/health returns its normal response and /api/ready returns 503. No Atlas connection has been verified without credentials.

## Environment

Copy `.env.example` to `.env`. `NODE_ENV` defaults to `development`, `PORT` to `5001`, and `CLIENT_URL` to `http://localhost:5173`. `MONGODB_URI` enables database connectivity.

Phase 2 authentication uses:
- `JWT_SECRET` — secret used to sign/verify HS256 JWTs (required for auth endpoints; use 32+ random characters, e.g. `openssl rand -hex 32`). Never hardcode or commit secrets.
- `JWT_EXPIRES_IN` — token lifetime (defaults to `1d`).
- `BCRYPT_ROUNDS` — bcrypt cost factor (defaults to `12`).
- `ADMIN_EMAIL`, `ADMIN_PASSWORD` (12+ chars), and optional `ADMIN_NAME` — used exclusively by `npm run seed:admin`.

Phase 3–7 environment options:
- `SIMULATOR_INTERVAL_MS` — simulator tick interval in milliseconds (defaults to `2500`).
- `DEMO_MAX_OVERS` — innings overs for the `demo` match (defaults to `20`).
- `GROQ_API_KEY` — optional Groq REST API key for LLM commentary, Ask the Match, chat moderation, and Crowd vs AI reasoning (never committed to `.env.example` or logs).
- `GROQ_MODEL` — Groq model identifier for commentary and other match features (defaults to `qwen/qwen3.8-27b`).
- `GROQ_MODERATION_MODEL` — optional dedicated Groq model identifier for chat moderation (defaults to `openai/gpt-oss-safeguard-20b`). Shares global concurrency and priority scheduling while maintaining an isolated per-model circuit breaker (local and in Redis under `krikbuzz:ai:circuit:<model>`) so background commentary exhaustion on `GROQ_MODEL` does not lock out chat moderation.
- `GROQ_MODERATION_TIMEOUT_MS` — chat classification timeout in ms (defaults to `12000`).
- `GROQ_TIMEOUT_MS` — Groq HTTP timeout in ms (defaults to `4000`).
- `AI_COMMENTARY_CONCURRENCY` — bounded async commentary worker concurrency (defaults to `2`).

- `REDIS_URL` — optional Redis connection URL (`redis://` or `rediss://`). Leave empty for single-instance local development (`redis: "disabled"` in `/api/ready`). Optional tuning: `REDIS_CONNECT_TIMEOUT_MS`, `REDIS_COMMAND_TIMEOUT_MS`, `REDIS_MAX_RECONNECT_ATTEMPTS`, `SIMULATOR_LEASE_TTL_MS` (`10000`), `SIMULATOR_LEASE_RENEW_INTERVAL_MS` (`3000`), `SIMULATOR_FOLLOWER_RETRY_INTERVAL_MS` (`2500`). Never commit the local `.env` file.

## Commands

- `npm run dev` starts the API and web development servers.
- `npm run build` builds shared code, API and web.
- `npm run typecheck` checks TypeScript across workspaces.
- `npm run lint` runs ESLint.
- `npm test` runs the automated Vitest + Supertest suite.
- `npm run db:check` pings the configured database.
- `npm run seed:admin` explicitly creates the initial administrator account from `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
- `npm run start -w @krikbuzz/api` starts the built API after a build.

## Feature status

Phase 2 provides real MongoDB-backed user accounts, signup (`POST /api/auth/signup`), login (`POST /api/auth/login`), JWT Bearer authentication, server-side role authorization (`fan` and `admin`), explicit admin seeding, and protected frontend profile access (`GET /api/users/me`).

Phase 3 provides a persistent cricket scoring engine, `Match` and `Ball` MongoDB models, an autonomous always-live `demo` match simulator (`INNINGS_1 → INNINGS_BREAK → INNINGS_2 → COMPLETE → NEW_CYCLE`), restart recovery, and live match/ball replay APIs (`GET /api/matches`, `GET /api/matches/:id`, `GET /api/matches/:id/balls?since=<seq>`).

Phase 4 adds the real-time WebSocket hub (`/ws?matchId=<id>&since=<seq>`), paginated missed-ball replay with race-free live transition, persistence-gated broadcasting, and real-time `useLiveMatch` WebSocket integration in Live Stadium and Match Hub (`LIVE` / `RECONNECTING` / `OFFLINE` status with automatic exponential-backoff reconnect and HTTP fallback).

Phase 5 adds persistent authenticated over predictions (`POST /api/matches/:id/predictions`), over lock & settlement scoring (`10` exact, `3` adjacent, `0` miss, including all extras), pre-lock Crowd Pulse privacy, deterministic statistical Crowd vs AI over predictions, paginated live match leaderboards (`GET /api/matches/:id/leaderboard`), and live WebSocket prediction/crowd/leaderboard events in Live Stadium and Fan Arena.

Phase 6 adds persistent XP & level progression (`Rookie` through `Legend`) separate from prediction points, deterministic Fan DNA classification (`Oracle`, `Clutch King`, `Risk Taker`, `Specialist`, `Rookie`), persistent unlocked achievements, private invite-code Rivalry Rooms (`/api/rooms`), real-time authenticated WebSocket reward/room events, and full integration across Fan Arena, Profile, and Rivalry Rooms.

Phase 7 adds AI Match Intelligence powered by Groq with deterministic fallbacks: asynchronous per-ball AI commentary (`AiCommentaryModel` + `commentary:generated` WS event), authenticated fact-grounded Ask the Match (`POST /api/matches/:id/ask`) with prompt-injection and out-of-scope guards, AI-moderated real-time Fan Chat (`GET`/`POST /api/matches/:id/chat` with 5 msgs/10s per-user rate limit, HTTP `422` toxic-content rejection, fail-closed `503` when upstream Groq moderation fails, and `chat:message`/`chat:blocked` WS events), and optional Groq explanations in `CrowdVsAI` that never override the statistical prediction bucket.

Phase 8.1 adds role-gated Admin Simulation Controls (`/admin`, start/pause/resume/step/status APIs) with operational safety guards. Phase 8.2 adds optional `ioredis` infrastructure, cross-instance WebSocket Pub/Sub fan-out, atomic Lua rate limiting, shared Groq coordination, and separate `/api/ready` Redis telemetry. Phase 8.3 adds distributed simulator leader election, monotonic Redis fencing tokens, MongoDB conditional fencing enforcement against stale leaders, automatic follower crash failover, Redis-outage simulation pause, and leader telemetry in `/admin`.

### Running two local API instances (distributed mode)

1. Ensure Redis is running locally (`redis://127.0.0.1:6379`) and `MONGODB_URI` + `REDIS_URL` are set in `.env`.
2. Terminal 1: `PORT=5001 npm run start -w @krikbuzz/api`
3. Terminal 2: `PORT=5002 npm run start -w @krikbuzz/api`
4. Query `/api/admin/matches/demo/status` on both ports to confirm one `LEADER` and one `FOLLOWER`, and stop the leader process (`Ctrl+C`) to observe immediate lease handover and monotonic `fencingToken` promotion on the surviving node.

## Administrator provisioning & test accounts

1. Configure `MONGODB_URI`, `ADMIN_EMAIL`, and a strong `ADMIN_PASSWORD` (minimum 12 characters) in `.env`.
2. Run `npm run seed:admin`.
3. Public signup (`/api/auth/signup` and `/signup`) always creates `fan` accounts and never accepts a user-supplied `role`. `seed:admin` is idempotent for existing admins and refuses to silently promote an existing `fan` account.

## AI usage log

- **Commentary (`commentary`)**: Asynchronous bounded queue with sequence-keyed batching (`AI_COMMENTARY_BATCH_SIZE=3`, `AI_COMMENTARY_BATCH_WINDOW_MS=4000`) after `Ball` persistence (`qwen/qwen3.8-27b` default via `GROQ_API_KEY`), grounded strictly in delivery JSON facts; routes through the shared `GroqRequestManager` (global concurrency, pacing, bounded priority queue, `Retry-After` handling, RPD-aware circuit breaker) and falls back deterministically per delivery if unavailable so `"ball"` WS delivery is never delayed.
- **Ask the Match (`ask`)**: Retrieves bounded verified `Match`, last 10 `Ball` records, and locked `AiOverPrediction` before prompting Groq; blocks prompt-injection attempts and unsupported external queries; falls back deterministically when unconfigured/unavailable.
- **Chat moderation (`moderation`)**: Checks regex safety rules first, then Groq classification when `GROQ_API_KEY` is set; blocks toxic content (`422`), refuses unmoderated publication (`503`) if Groq fails/times out, and never broadcasts blocked messages.
- **Crowd vs AI (`crowd_explanation`)**: Keeps deterministic statistical `bucket` authoritative and optionally asks Groq for a 1-sentence explanation using historical match facts only.
- Audit metrics (feature, matchId, provider, status, latency, seq) are stored in `aiLogs` without logging prompts or secrets.

## Known limitations

- On the current development machine, no local `redis-server` binary or running Docker daemon is present, so Phase 8.2 and Phase 8.3 multi-instance coordination suites run against `InMemoryRedisCluster` (mocked Redis transport) alongside real `MongoMemoryServer` rather than an external live Redis daemon.
- When Redis is unavailable, rate limiting and Groq request pacing fall back cleanly to per-process in-memory enforcement (per-instance rather than cluster-wide until Redis recovers), and distributed simulation enters `PAUSED_REDIS_UNAVAILABLE` rather than risking uncoordinated dual-leader writes.
- Local `groqRequestManager` priority queues remain per-instance ahead of the shared Redis slot lease; cluster-wide strict FIFO queueing across processes is deferred.
- Frontend JWTs are stored in `sessionStorage` (tab-scoped, cleared on tab/browser close) rather than `localStorage`; migrating to `HttpOnly` SameSite cookies is recommended for stronger XSS defense in production.
- 100-concurrent-user load capacity has not yet been benchmarked (Phase 8.4 load testing is not started).
- Public repository creation timing and production deployment have not been verified.

See [TESTING.md](TESTING.md), [API_CONTRACT.md](API_CONTRACT.md), [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), [PROJECT_SPEC.md](PROJECT_SPEC.md) and [TASKS.md](TASKS.md).

## Phase 1 & Phase 2 interface

The responsive application includes Match Hub, Live Stadium, Fan Arena, AI Match Desk, Fan Zone, protected My Profile, rivalry rooms, and live Sign-in / Signup screens. Navigation is available at the following routes.

| Screen | Route |
| --- | --- |
| Match Hub | `/` |
| Live Stadium | `/match/coastal-vs-metro` |
| Fan Arena | `/arena` |
| AI Match Desk | `/ai` |
| Fan Zone | `/fan-zone` |
| Profile (protected) | `/profile` |
| Admin Ops (admin only) | `/admin` |
| Rivalry Rooms | `/rooms` and `/rooms/:roomId` |
| Authentication | `/login` and `/signup` |

Match hub, live stadium, predictions, leaderboards, progression, Fan DNA, achievements, rivalry rooms, ball commentary, Ask the Match, and moderated fan chat are connected to the Express + MongoDB + WebSocket backend (while upcoming exhibition fixtures on the home grid remain preview cards).

Motion for React handles entrance, selection feedback and transitions. Lenis supplies wheel scrolling and anchor handling, with native scrolling for reduced-motion users and nested chat panels. Inter is bundled locally.

Stadium photos are public-domain images from Wikimedia Commons. Credits and modifications are recorded in [image credits](apps/web/public/images/credits.txt). The hero uses Trent Bridge at Night by PaddyBriggs. Match cards use Edgbaston and MCG photographs. The visual venues do not represent the fictional fixtures.

### Screenshots

- [Home desktop](docs/screenshots/home-desktop.png) · [Home mobile](docs/screenshots/home-mobile.png)
- [Stadium desktop](docs/screenshots/stadium-desktop.png) · [Stadium mobile](docs/screenshots/stadium-mobile.png)
- [Fan Arena](docs/screenshots/fan-arena.png) · [AI Match Desk](docs/screenshots/ai-match-desk.png)

Run `npm run test:ui` to verify routes and interactions and refresh screenshots. The script uses installed Chrome on macOS, a browser at CHROME_PATH, or Playwright’s installed Chromium.
