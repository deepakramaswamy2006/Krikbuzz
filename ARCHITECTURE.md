# Architecture

## Phase 0

```mermaid
flowchart LR
  Browser --> Vite[React / Vite]
  Vite --> API[Express API]
  API --> Mongo[(MongoDB Atlas)]
  Shared[Shared Zod schemas] --> Vite
  Shared --> API
```

The browser calls /api/health through the Vite development proxy. Express exposes health and readiness separately. The readiness route pings the current Mongoose connection. API startup continues if the database is absent or unreachable, and readiness reports unavailable. A standalone connectivity command connects, pings and disconnects.

apps/web owns presentation, apps/api owns HTTP and database access, and packages/shared owns cross-runtime schemas. Pino supplies structured API logs. The shared workspace is built before the API production build.

## Planned architecture

The match simulator will persist balls and monotonically increasing sequences in MongoDB before publishing them to WebSocket subscribers. Reconnects will buffer live events while replaying stored sequences. Prediction settlement will use transactions and unique identifiers. Backend AI services will use a provider abstraction and stored facts, with asynchronous commentary processing. Redis fan-out and simulator coordination are planned for multiple instances.

Future collections and relationships are described in DATABASE_SCHEMA.md. Authentication, authorization and private rooms are planned for subsequent phases. Deployment targets are described in DEPLOYMENT.md.

## Trade-offs

The API can run without a database for foundation development. Database-dependent functionality must require readiness. The development proxy reads the API port from the environment. No simulator, WebSocket server, AI worker or distributed infrastructure is active yet.

## Phase 1 frontend

React Router loads screens on demand. The layout owns navigation, the footer, scrolling and toast presentation. Feature components live under components/cricket, predictions, gamification, ai and social. Shared primitives follow shadcn/ui composition patterns using Radix, class-variance-authority and Tailwind utilities.

Typed fixtures live in data/demo.ts. Zustand shares the selected demo prediction, chat, room membership and profile name across routes. State is in memory and resets on reload. TanStack Query checks the existing health endpoint. Recharts is lazy-loaded for the run progression chart.

Motion handles transitions and parallax. Lenis handles desktop wheel scrolling and anchors, while reduced-motion users receive native scrolling. Chat uses data-lenis-prevent for independent scrolling. Local images and credits reside under apps/web/public/images. No new backend services were introduced in Phase 1.

## Phase 2 authentication and security architecture

- **User persistence**: `apps/api/src/models/User.ts` stores accounts in MongoDB Atlas (`users` collection) with lowercase-normalized unique `email`, trimmed `name`, bcrypt `passwordHash` (`select: false`), `role` (`fan` | `admin`), `xp`, and `level`.
- **Password hashing**: `apps/api/src/utils/password.ts` uses `bcryptjs` with `BCRYPT_ROUNDS` (default `12`).
- **JWT authentication**: `apps/api/src/utils/jwt.ts` signs and verifies HS256 JWTs (`sub`, `role`, `exp`) using `JWT_SECRET` and `JWT_EXPIRES_IN` (default `1d`).
- **Server-side authorization**: `requireAuth` (`apps/api/src/middleware/auth.middleware.ts`) validates the Bearer token, loads the live user record from MongoDB, and attaches safe profile fields to `request.user`. `requireRole` / `requireAdmin` (`apps/api/src/middleware/admin.middleware.ts`) authorizes against the current database role rather than trusting token claims or client payloads.
- **Explicit admin provisioning**: `npm run seed:admin` (`apps/api/src/db/seedAdmin.ts`) creates an admin from `ADMIN_EMAIL` and `ADMIN_PASSWORD` safely, is idempotent on repeat runs, and refuses to promote an existing fan account.
- **Security middleware & trade-offs**: Express applies `helmet`, `cors` (restricted to `CLIENT_URL`), a `32kb` JSON body limit, Zod validation from `@krikbuzz/shared`, and an in-memory `express-rate-limit` middleware on `/api/auth/signup` and `/api/auth/login` (single-process only; Redis-backed rate limiting is deferred to a later phase).
- **Frontend integration**: `apps/web/src/lib/api.ts`, `apps/web/src/store/authStore.ts`, and `apps/web/src/components/auth/ProtectedRoute.tsx` connect `/signup`, `/login`, `/profile`, and navigation logout to `/api/auth/*` and `/api/users/me`. Tokens are stored in `sessionStorage` (tab-scoped, cleared on tab/browser close) rather than `localStorage` to reduce cross-session persistence; `HttpOnly` SameSite cookies would provide stronger XSS protection in a future hardening pass. Predictions, chat, AI, rivalry rooms, and leaderboards remain Phase 1 local UI previews.

## Phase 3 cricket engine & always-live simulator

- **Scoring engine (`apps/api/src/engine/scoring.ts`)**: Pure, validated rules enforcing cricket laws—wides and no-balls do not increment `legalBalls`; byes and leg-byes are legal deliveries without charging runs conceded to the bowler; run-outs can occur on legal deliveries without crediting a bowler wicket; overs are formatted strictly as `<completedOvers>.<ballsInOver>` from `legalBalls`; run rate uses `(runs * 6) / legalBalls`.
- **Deterministic delivery generator (`apps/api/src/engine/simulatorGenerator.ts`)**: Uses a Mulberry32 PRNG seeded by `(simulationCycle, seq)` to produce realistic T20 delivery outcomes (dots, 1–3, 4s, 6s, wides, no-balls, byes, leg-byes, bowled, caught, lbw, stumped, run-out).
- **Simulator lifecycle (`apps/api/src/services/matchSimulator.ts`)**: Starts automatically when the API connects to MongoDB (default interval `2500 ms` via `SIMULATOR_INTERVAL_MS`), runs independently of connected browsers, and transitions `INNINGS_1 → INNINGS_BREAK → INNINGS_2 → COMPLETE → NEW_CYCLE` (which increments `simulationCycle`, resets innings counters, and preserves monotonic `lastSeq`).
- **Atomic persistence & restart recovery**: On replica-set/Atlas topologies, `BallModel.create` and `MatchModel.findOneAndUpdate` commit inside a MongoDB transaction (`session.withTransaction`). On standalone topologies without transactions, the simulator creates the ball (guarded by unique `(matchId, seq)`), applies a conditional update `{ matchId, lastSeq, status }`, and deletes the uncommitted ball if the match update fails. On startup, `ensureDemoMatch` loads the existing `demo` match and reconciles any persisted ball ahead of `lastSeq`. Graceful shutdown clears the interval and awaits any in-flight tick before disconnecting.
- **Scoreboard & HTTP API (`apps/api/src/services/scoreboard.ts`, `apps/api/src/routes/matches.routes.ts`)**: Exposes `GET /api/matches`, `GET /api/matches/:id`, and `GET /api/matches/:id/balls?since=<seq>&limit=<limit>` using indexed queries and bounded limits.

## Phase 4 real-time WebSocket delivery & replay

- **WebSocket Hub (`apps/api/src/ws/matchHub.ts`)**: Attaches a `ws` (`noServer: true`, max payload `16 KiB`, max `1000` connections, 1 MiB per-client backpressure limit, 30s ping/pong heartbeat sweep) upgrade handler at `/ws?matchId=<id>&since=<seq>`.
- **Persistence-before-broadcast**: `matchSimulator` emits `onBallPersisted` only after MongoDB persistence succeeds (`runDemoSimulationStep` transaction or conditional update), and [server.ts](apps/api/src/server.ts) forwards persisted balls to `matchHub.publishBall`. Unpersisted or failed writes are never broadcast.
- **Race-free replay-to-live transition**:
  1. Register the subscriber in `mode: 'replaying'` under `subscribersByMatch` **before** querying MongoDB.
  2. Any live balls published while replay queries are executing are pushed into the subscriber's ordered `buffer`.
  3. Replay persisted balls (`seq > since`) in ascending paginated batches (`limit = 100`, supporting > 200 missed balls without skipping).
  4. Verify no gap exists before `buffer[0]` (querying any remaining interval if needed), then **synchronously** drain `buffer` through `sendOrderedBall` (which deduplicates `seq <= lastSentSeq`) and flip `mode = 'live'` without yielding to the event loop.
- **Frontend integration (`apps/web/src/hooks/useLiveMatch.ts`)**: Match Hub (`Home.tsx`) and Live Stadium (`Stadium.tsx`) fetch the initial HTTP snapshot (`getMatch` + `getBalls`), open `/ws?matchId=<id>&since=<lastSeq>`, apply live `"ball"` events incrementally, ignore duplicates, recover sequence gaps via HTTP, reconnect with exponential backoff + jitter (`LIVE` / `RECONNECTING` / `OFFLINE`), fall back to 3s HTTP polling when `OFFLINE`, and close sockets cleanly across React Strict Mode remounts.

## Phase 5 predictions, scoring & leaderboard

- **Models & idempotency**: `PredictionModel`, `OverPredictionStateModel`, `AiOverPredictionModel`, and `UserMatchStatsModel` track per-over predictions, lock/settlement state, statistical AI calls, and match points separately from `User.xp`. Atomic conditional transitions (`status: { $ne: 'SETTLED' }`) prevent duplicate point awards across replays or restarts.
- **Over lifecycle**: On the first delivery of an over, `lockOverPredictions` locks `OPEN` calls and broadcasts `prediction:locked` + `crowd:updated` (revealing bucket distribution and the pre-stored AI prediction). On over completion (6th legal ball or innings end), `settleOverPredictions` sums `Ball.runs` (including all extras), scores `10`/`3`/`0` points, updates `UserMatchStats`, and broadcasts `prediction:settled` + `leaderboard:updated`.
- **Statistical AI baseline (`apps/api/src/services/aiPrediction.ts`)**: Generates and stores an over prediction strictly before the over begins using only historical innings balls, run rate, phase, and wickets, hidden from clients until lock.

## Phase 6 progression, Fan DNA, achievements & Rivalry Rooms

- **Idempotent XP & levels (`apps/api/src/services/progression.ts`, `apps/api/src/engine/progressionRules.ts`)**: `XpTransactionModel` enforces unique `(userId, referenceId)` so prediction submit (+5 XP), exact (+20 XP), adjacent (+8 XP), daily login (+5 XP/day), and Rivalry Room challenge (+15 XP) awards are never duplicated. `User.xp` and `User.level` update atomically across thresholds (`Rookie` 0, `Contender` 50, `Specialist` 150, `Expert` 350, `Champion` 700, `Legend` 1200), keeping XP separate from prediction leaderboard points.
- **Fan DNA & Achievements**: `classifyFanDna` requires a minimum of 3 settled predictions before moving beyond `Rookie`, deterministically classifying `Oracle`, `Clutch King`, `Risk Taker`, and `Specialist` on settlement. `UserAchievementModel` enforces unique `(userId, code)` awards across 7 central definitions.
- **Private Rivalry Rooms (`apps/api/src/services/rooms.ts`, `apps/api/src/routes/rooms.routes.ts`)**: Rooms use `crypto.randomBytes` 8-char invite codes, enforce membership (`403` for non-members) on all detail/leaderboard/leave routes, transfer ownership on leave, and push private `xp:updated`, `level:up`, `achievement:unlocked`, `fan-dna:updated`, `room:member-joined`, and `room:leaderboard-updated` events only to JWT-authenticated WebSocket connections belonging to that user or room.

## Phase 7 AI Match Intelligence, Commentary & Moderated Chat

- **Groq REST client (`apps/api/src/services/groqClient.ts`)**: Uses Node `fetch` with `AbortSignal.timeout(GROQ_TIMEOUT_MS)` (`4000 ms` default), bounded retries, injectable test transport (`setGroqTransport`), and latency/status audit logging in `AiLogModel` (`aiLogs`) without logging secrets.
- **Asynchronous Ball Commentary (`apps/api/src/services/aiCommentary.ts`)**: Triggered from `matchSimulator` `onBallPersisted` via a bounded FIFO queue (`AI_COMMENTARY_CONCURRENCY`, default `2`, queue cap `50`). Never delays WebSocket `"ball"` broadcast, deduplicates on `{ matchId, seq }`, persists to `AiCommentaryModel`, emits `commentary:generated` over `matchHub`, and falls back deterministically when Groq is unconfigured or unavailable.
- **Ask the Match (`apps/api/src/services/askMatch.ts`)**: Enforces prompt-injection and external-question guards, constructs a bounded context (live `Match`, latest 10 `Ball` rows, locked `AiOverPrediction`), uses Groq when configured with deterministic grounded fallback, and exposes `POST /api/matches/:id/ask` (`requireAuth`).
- **Moderated Fan Chat (`apps/api/src/services/chat.ts`)**: Applies per-user rate limiting (5 messages / 10s -> HTTP `429`), `clientRequestId` deduplication, deterministic safety checks + Groq classification when configured (blocking with HTTP `422` + private `chat:blocked` event and never saving/broadcasting blocked text, or failing closed with HTTP `503` if Groq errors/times out), and broadcasts accepted messages via `chat:message`.
- **Crowd vs AI (`apps/api/src/services/aiPrediction.ts`)**: Preserves the deterministic statistical `bucket` calculated prior to over start and uses Groq solely to phrase a concise 1-sentence explanation when configured.

## Phase 8.1 Admin Simulation Controls & Match Operations

- **Simulator Lifecycle (`STOPPED → RUNNING → PAUSED → RUNNING`)**: `MatchSimulatorService` (`apps/api/src/services/matchSimulator.ts`) separates manual admin pause (`manualPaused`) from database outage pause (`paused_db_outage`), prevents duplicate interval creation (`startInFlight`), shares an `inFlight` mutex between scheduled ticks and manual `POST /api/matches/:id/simulate` steps, preserves monotonic `lastSeq` across pause/resume/step transitions, and records bounded non-secret control events (`recentEvents`).
- **Authorized Operations API (`apps/api/src/routes/admin.routes.ts`, `matches.routes.ts`, `services/adminMatchOps.ts`)**: Exposes `/api/admin/matches/:id/start`, `/api/admin/matches/:id/pause`, `/api/admin/matches/:id/resume`, `/api/admin/matches/:id/status`, and `/api/matches/:id/simulate`, all guarded by `requireAuth` + `requireAdmin` (verifying current database user role).
- **Admin Operations UI (`apps/web/src/pages/AdminOps.tsx`)**: Role-gated (`/admin`, `<ProtectedRoute requiredRole="admin" />`) operations console displaying live scoreboard, simulation state, sequence number, MongoDB connectivity, Redis/PubSub state, WebSocket subscriber count, AI circuit-breaker state, recent control events, and confirmation-protected Start/Pause/Resume/Simulate Step controls without exposing secrets or prompts.

## Phase 8.2 Redis Infrastructure & Distributed Coordination

- **Redis Service (`apps/api/src/services/redis.ts`)**: Uses `ioredis` with separate connections for commands/Lua (`cmdClient`), Pub/Sub publishing (`pubClient`), and Pub/Sub subscribing (`subClient`), bounded exponential-backoff reconnects (`retryStrategy`), and safe error tracking without credentials. Runs in `disabled` mode when `REDIS_URL` is omitted so local development stays zero-dependency.
- **Distributed WebSocket Fan-Out (`apps/api/src/ws/matchHub.ts`)**: Publishes local `ball`, `match`, `user`, and `room` events to `krikbuzz:ws:events` with unique `originInstanceId` and stable `eventId`. Receiving hubs validate envelopes via Zod, suppress self-originated/duplicate `eventId` deliveries, preserve `userId` & `memberUserIds` authorization on private events, and never rebroadcast received Redis events.
- **Atomic Shared Rate Limiting (`apps/api/src/services/rateLimiter.ts`, `rateLimit.middleware.ts`, `chat.ts`, `ai.routes.ts`)**: Uses atomic Redis Lua (`INCR` + conditional `PEXPIRE`) for auth (`20 / 15m` per IP), chat (`5 / 10s` per user), and Ask Match (`10 / 60s` per user), falling back to per-process in-memory windows when Redis is unavailable rather than allowing unlimited traffic.
- **Distributed AI Coordination (`apps/api/src/services/groqRequestManager.ts`)**: Shares global Groq concurrency leases (`ZSET` + TTL pruning), minimum dispatch pacing (`AI_MIN_INTERVAL_MS`), and shared circuit-breaker state (`krikbuzz:ai:circuit`) via Lua `EVAL` across instances, falling back cleanly to local `GroqRequestManager` pacing on Redis outage.
- **Simulator Lease Groundwork (`apps/api/src/services/simulatorLease.ts`)**: Provides atomic owner-checked `acquire`, `renew`, `release`, and `inspect` primitives ahead of Phase 8.3 leader election without changing single-instance simulator behavior yet.

## Phase 8.3 multi-instance reliability, leader election & crash recovery

- **Fenced Redis lease election (`apps/api/src/services/redis.ts`, `apps/api/src/services/simulatorLease.ts`)**: When `REDIS_URL` (or a configured test adapter) is present, `MatchSimulatorService` enables distributed mode. `LUA_ACQUIRE_FENCED_LEASE` atomically sets `<leaseKey>` (`PX <SIMULATOR_LEASE_TTL_MS>`, `NX`) to `<ownerId>|<fencingToken>` using a monotonically incremented Redis counter (`INCR <fenceKey>`). Renewal and release verify exact `ownerId|fencingToken` equality via Lua so a follower or superseded leader can never extend or release another node's lease.
- **MongoDB fencing & stale-leader write rejection (`apps/api/src/models/Match.ts`, `apps/api/src/services/matchSimulator.ts`)**: Upon acquiring a Redis lease, the leader executes `claimMatchLeadership(matchId, ownerId, fencingToken)` to atomically advance `Match.fencingToken` and `Match.leaderInstanceId` only if `Match.fencingToken < fencingToken`. Every step in `applyStepWithSession` checks `fencingToken === expectedFencingToken` inside the MongoDB transaction (or conditional `findOneAndUpdate` fallback, deleting only speculative balls inserted by that caller — never `E11000` balls belonging to a newer leader). Any write failure raises `StaleLeaderError`, causing immediate local revocation without publishing to WebSockets.
- **Heartbeat renewal, safety margin & failover**: Leaders renew every `SIMULATOR_LEASE_RENEW_INTERVAL_MS` (`3000 ms` default, TTL `10000 ms`). Before each delivery tick (`LEASE_SAFETY_MARGIN_MS = 250ms`), expiring leases trigger a synchronous renewal; failed renewals or Redis outages immediately transition the node to `FOLLOWER` or `PAUSED_REDIS_UNAVAILABLE`. Followers poll every `SIMULATOR_FOLLOWER_RETRY_INTERVAL_MS` (`2500 ms` default) and upon crash/TTL expiry or graceful `stop()` release, the promoted leader reads live MongoDB state (`ensureDemoMatch` + `lastSeq`) and resumes cleanly without resetting scores or replaying deliveries.
- **Single-instance preservation & distributed admin controls (`apps/api/src/services/adminMatchOps.ts`, `apps/web/src/pages/AdminOps.tsx`)**: When `REDIS_URL` is unset, `MatchSimulatorService` runs in `SINGLE_INSTANCE` mode identically to Phase 8.1. In distributed mode, `POST /api/matches/:id/simulate`, `pause`, and `resume` reject follower nodes with `HTTP 409`, while `GET /api/admin/matches/:id/status` exposes `instanceId`, `leadershipState`, `leaseOwner`, `fencingToken`, `leaseExpiresAt`, `lastLeaseRenewalAt`, `canSimulateLocally`, `lastFailureReason`, and `leadershipHistory`.
- **Consistency & boundary notes**: MongoDB conditional fencing protects `Match` updates and transactional commits atomically. On standalone MongoDB topologies without multi-document transactions, an extreme sub-millisecond pause between speculative `BallModel.create` and conditional `MatchModel.findOneAndUpdate` uses caller-scoped cleanup; full single-transaction guarantees rely on replica-set/Atlas topologies (which production Atlas provides). Also note that Redis disconnect causes an unrenewed lease key to protect mutual exclusion until its TTL expires (`SIMULATOR_LEASE_TTL_MS`) before re-election promotes a leader cleanly.
