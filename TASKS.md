# Tasks

## Phase 0 — Foundation

- [x] Inspect the empty project directory and installed Node/npm.
- [x] Create npm workspaces and TypeScript configuration.
- [x] Add React/Vite/Tailwind application shell.
- [x] Add Express app, server, health and readiness routes.
- [x] Add Mongoose connection and connectivity command.
- [x] Add lint, typecheck, build and test scripts.
- [x] Create project documentation and environment example.
- [ ] Verify Atlas connectivity with a supplied URI.
- [x] Complete local checks and record results in TESTING.md.

## Later phases

Phase 1 — premium UI foundation. Phase 2 — authentication and models. Phase 3 — simulator and scoreboard. Phase 4 — realtime and replay. Phase 5 — predictions and Fan Arena. Phase 6 — crowd intelligence. Phase 7 — AI and chat. Phase 8 — Rivalry Rooms. Phase 9 — deployment and production readiness.

Stop after Phase 0 pending instruction.

## Phase 1 — Premium UI foundation

- [x] Build responsive routed screens and shared components.
- [x] Add local typed fixtures and interactive demo state.
- [x] Add motion, smooth scrolling and reduced-motion support.
- [x] Add optimized stadium photography and credits.
- [x] Capture six requested screenshots.
- [x] Verify routes at 360, 390, 768, 1024 and 1440 pixels.
- [ ] Verify on physical mid-range mobile hardware.

Stop after Phase 1 pending instruction. Backend-dependent features remain planned.

## Phase 2 — Authentication, User Model & Frontend Auth Integration

- [x] Reviewed the existing database connection and collection plan.
- [x] Verified MongoDB Atlas connectivity (`npm run db:check`).
- [x] Implemented Mongoose `User` model with unique normalized `email` index, `passwordHash` exclusion, and serializers.
- [x] Implemented `bcryptjs` password hashing/verification and HS256 JWT utilities.
- [x] Implemented `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/users/me`, and `GET /api/admin/status`.
- [x] Implemented `auth.middleware.ts`, `admin.middleware.ts`, and in-memory auth rate limiting, Helmet, and CORS.
- [x] Implemented explicit idempotent `npm run seed:admin` command.
- [x] Integrated `/signup`, `/login`, `/profile` (`ProtectedRoute`), header navigation, and logout with the backend API.
- [x] Added Vitest + Supertest integration tests for User model, signup, login, JWT, RBAC, profile, rate limiting, and admin seed.
- [x] Updated documentation and `.env.example`.

## Phase 3 — Persistent Cricket Engine, Simulator & Live Scoreboard

- [x] Implemented `Match` and `Ball` Mongoose models with unique `(matchId, seq)` and `(matchId)` indexes.
- [x] Implemented pure cricket scoring engine (`scoring.ts`) covering dots, 1–6, wides, no-balls, byes, leg-byes, wickets, run-outs, overs formatting, and run rate.
- [x] Implemented always-live `demo` simulator (`2500 ms` default interval, deterministic delivery generator, full 2-innings lifecycle, cycle rollover without resetting `seq`, startup recovery, atomic persistence, and graceful shutdown).
- [x] Implemented reusable scoreboard service and `GET /api/matches`, `GET /api/matches/:id`, and `GET /api/matches/:id/balls?since=<seq>` endpoints.
- [x] Connected Live Stadium (`/match/demo` and `/match/coastal-vs-metro`) and Match Hub hero card to the real match API with loading, error, empty, and polling status states.
- [x] Added scoring, persistence, restart recovery, lifecycle, and match API automated tests.
- [x] Updated documentation and `.env.example`.

## Phase 4 — Real-Time WebSocket Infrastructure

- [x] Added shared `wsBallEventSchema` and `matchIdSchema` in `@krikbuzz/shared`.
- [x] Implemented `MatchWebSocketHub` (`/ws?matchId=<id>&since=<seq>`) with per-match subscriber sets, serialized delivery, backpressure limits, and 30s ping/pong heartbeats.
- [x] Implemented race-free paginated missed-ball replay (> 200 balls) and live-buffer handoff.
- [x] Wired `matchSimulator.onBallPersisted` to `matchHub.publishBall` so only committed deliveries are broadcast.
- [x] Implemented `useLiveMatch` hook in `apps/web` with initial HTTP snapshot, WebSocket live updates, duplicate suppression, gap recovery, StrictMode-safe cleanup, exponential backoff + jitter reconnect, `LIVE`/`RECONNECTING`/`OFFLINE` status, and HTTP fallback.
- [x] Updated Vite dev proxy for `/ws` WebSocket upgrades and connected `Stadium.tsx` and `Home.tsx`.
- [x] Added WebSocket server tests (`ws.hub.test.ts`), frontend client hook tests (`useLiveMatch.test.ts`), and multi-client Playwright browser checks.
- [x] Updated documentation.

## Phase 5 — Predictions, Scoring Engine & Live Leaderboard

- [x] Implemented `Prediction`, `OverPredictionState`, `AiOverPrediction`, and `UserMatchStats` models with unique compound indexes.
- [x] Implemented prediction scoring (`10`/`3`/`0`) including all extras (`batterRuns + extras`) and idempotent settlement.
- [x] Integrated over lock, next-over AI pre-generation, and over settlement into `matchSimulator` + `matchHub` (`prediction:locked`, `prediction:settled`, `leaderboard:updated`, `crowd:updated`).
- [x] Implemented `POST /api/matches/:id/predictions`, `GET /api/matches/:id/predictions/me`, `GET /api/matches/:id/predictions/crowd`, and `GET /api/matches/:id/leaderboard` with pre-lock privacy and pagination.
- [x] Connected `PredictionPanel`, `CrowdPulse`, `CrowdVsAI`, `Leaderboard`, `Stadium.tsx`, and `Arena.tsx` to live APIs and WebSocket events.
- [x] Added automated prediction, scoring, privacy, leaderboard, idempotency, and WebSocket event tests (`predictions.test.ts`).
- [x] Updated documentation.

## Phase 6 — Fan Progression, Fan DNA, Achievements & Rivalry Rooms

- [x] Implemented `XpTransaction`, `UserProgression`, `UserAchievement`, `RivalryRoom`, and `RivalryRoomMember` models with unique idempotency and membership indexes.
- [x] Implemented atomic idempotent XP awards (+5 submit, +20 exact, +8 adjacent, +5 daily login, +15 rivalry challenge) and 6-tier level progression (`Rookie`–`Legend`).
- [x] Implemented deterministic Fan DNA classification (minimum 3 settled predictions) and 7 persistent server-side achievements.
- [x] Implemented private Rivalry Rooms API (`/api/rooms`, `/api/rooms/join`, `/api/rooms/:id`, `/api/rooms/:id/leave`, `/api/rooms/:id/leaderboard`) with unpredictable invite codes and strict membership authorization.
- [x] Extended `MatchWebSocketHub` with JWT socket auth and private `xp:updated`, `level:up`, `achievement:unlocked`, `fan-dna:updated`, `room:member-joined`, and `room:leaderboard-updated` events.
- [x] Integrated live XP, Fan DNA, achievements, prediction history, and Rivalry Rooms across Fan Arena, Profile, and Rooms screens.
- [x] Added automated tests (`predictions.rooms.test.ts`) and updated documentation.

## Phase 7 — AI Match Intelligence: Commentary, Ask the Match & Chat Moderation

- [x] Added `AiCommentary`, `AiLog`, and `ChatMessage` Mongoose models with unique commentary `(matchId, seq)` and deduplication indexes.
- [x] Implemented Groq REST client (`groqClient.ts`) with timeouts, bounded retries, audit logging without secrets, and `setGroqTransport` mock hook.
- [x] Implemented bounded-concurrency async ball commentary queue (`aiCommentary.ts`) emitted via `commentary:generated` without delaying `"ball"` broadcasts.
- [x] Implemented fact-grounded `POST /api/matches/:id/ask` with prompt-injection and out-of-scope guards plus deterministic fallback.
- [x] Implemented AI-moderated `GET`/`POST /api/matches/:id/chat` (5 msgs/10s rate limit, `422` toxic rejection, fail-closed `503` on upstream failure, `chat:message` and `chat:blocked` WS events).
- [x] Updated `aiPrediction.ts` so optional Groq reasoning enriches `CrowdVsAI` explanations without altering the statistical bucket.
- [x] Connected `BallTimeline`, `Stadium`, `AskPanel`, `AiDesk`, `ChatPanel`, and `FanZone` to real backend AI & chat APIs and WebSocket events.
- [x] Added mocked-Groq `ai.phase7.test.ts` suite and updated project documentation.

## Phase 8.1 — Admin Simulation Controls & Match Operations

- [x] Implemented `STOPPED → RUNNING → PAUSED → RUNNING` simulator lifecycle in `matchSimulator.ts` with duplicate-start prevention, idempotent pause/resume, concurrent-step prevention, outage-safe handling, and bounded `recentEvents` ring buffer.
- [x] Implemented `POST /api/matches/:id/simulate`, `POST /api/admin/matches/:id/start`, `POST /api/admin/matches/:id/pause`, `POST /api/admin/matches/:id/resume`, and `GET /api/admin/matches/:id/status` protected by `requireAuth` + `requireAdmin`.
- [x] Added role-aware `ProtectedRoute` (`requiredRole="admin"`), `adminApi`, `/admin` route, admin navigation link, and confirmation-guarded [AdminOps.tsx](apps/web/src/pages/AdminOps.tsx).
- [x] Added backend (`admin.ops.phase8_1.test.ts`) and frontend (`adminAccess.test.tsx`) automated tests and updated documentation.

## Phase 8.2 — Redis Infrastructure & Distributed Coordination

- [x] Added `ioredis`-based `RedisService` (`redis.ts`) with separate command/pub/sub clients, bounded reconnect strategy, disabled local-dev mode, and `InMemoryRedisCluster` test adapter.
- [x] Added cross-instance WebSocket Pub/Sub fan-out on `matchHub` (`krikbuzz:ws:events`) with origin suppression, `eventId` deduplication, malformed payload protection, and strict private user/room authorization.
- [x] Migrated auth (`20/15m`), chat (`5/10s`), and Ask Match (`10/60s`) rate limiters to atomic Redis Lua windows (`rateLimiter.ts`) with non-unlimited in-memory fallback.
- [x] Extended `GroqRequestManager` with shared Redis slot leases, global pacing, and shared circuit-breaker propagation.
- [x] Implemented `SimulatorLeaseManager` (`simulatorLease.ts`) atomic owner-safe lease primitives (Phase 8.3 groundwork).
- [x] Updated `/api/ready` to report MongoDB and Redis/PubSub readiness separately while preserving `/api/health`.
- [x] Added comprehensive Phase 8.2 isolated multi-hub/multi-instance tests (`redis.phase8_2.test.ts`) and updated documentation.

## Phase 8.3 — Multi-Instance Reliability, Simulator Leader Election & Crash Recovery

- [x] Integrated fenced Lua lease acquisition (`acquireFencedLease`), monotonic fencing tokens, and owner-token verification into `redis.ts` and `simulatorLease.ts`.
- [x] Added `Match.fencingToken`, `Match.leaderInstanceId`, `claimMatchLeadership`, `StaleLeaderError`, caller-scoped speculative ball cleanup, and conditional fencing enforcement in `matchSimulator.ts`.
- [x] Implemented `MatchSimulatorService` leader election, automatic renewal heartbeat, safety-margin check, Redis outage pause (`PAUSED_REDIS_UNAVAILABLE`), follower polling, crash failover recovery without sequence reset, graceful lease release on `stop()`, and follower rejection (`HTTP 409`) on manual simulation/pause/resume.
- [x] Extended `@krikbuzz/shared` `adminMatchStatusSchema`, `adminMatchOps.ts`, and `AdminOps.tsx` with distributed leadership telemetry and history.
- [x] Added multi-instance leader election/crash-recovery/fencing tests (`leader.election.phase8_3.test.ts`) and frontend follower-UI tests (`adminAccess.test.tsx`), and updated documentation.

Phase 8.4 (load testing) has not started.
