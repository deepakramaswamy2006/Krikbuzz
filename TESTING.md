# Testing

## Phase 0 checks

Run `npm test`, `npm run typecheck`, `npm run lint` and `npm run build`. The foundation API tests cover the exact health response, unavailable readiness without a connection, and JSON 404 handling.

Run `npm run db:check` with MONGODB_URI configured to verify Atlas connectivity. Without it the command exits unsuccessfully.

## Results

- Typecheck, lint and production build passed.
- Vitest passed all 3 API tests. The sandbox initially prevented opening a local listener, so the successful run used approved local listener access.
- Development smoke test passed with API health 200 and exact JSON, Vite proxy 200, and readiness 503 with no database configured.
- The initial port 5000 smoke test reached macOS AirTunes. The default API port was changed to 5001 and the smoke test passed.
- Database check exited 1 with “MONGODB_URI is not configured.” Atlas connectivity remains unverified.

## Phase 1 verification

The browser verification script starts the local API and web servers, checks all routes at 360, 390, 768, 1024 and 1440 pixels, checks horizontal overflow and loaded images, and exercises navigation, predictions, chat, reactions, demo AI, rooms and prototype signup. It checks console errors, sticky navigation, scrolling and reduced-motion fallback. Run `npm run test:ui` to repeat it and refresh docs/screenshots.

Browser checks use desktop Chromium viewport emulation. Physical mid-range device performance remains unmeasured.

### Phase 1 results

- TypeScript and ESLint passed.
- Vitest passed all 3 existing API tests.
- Production build passed with a Vite warning about the initial JavaScript chunk (approximately 832 kB uncompressed, 260 kB gzip).
- Playwright passed route and overflow checks at all five requested widths, mobile navigation, prediction confirmation, chat and reactions, demo AI answers, room creation, prototype signup, scrolling, sticky navigation and reduced-motion fallback.
- No browser console errors were observed during the successful run.
- Six screenshots were captured under docs/screenshots.

## Phase 2 database check

`npm run db:check` completed successfully and reported a MongoDB ping. The command does not identify the hosting provider, so this alone does not establish that the connection is to Atlas. No destructive database tests were run.

### MongoDB verification

A subsequent connection check reported that MONGODB_URI was configured, the hostname ended in `.mongodb.net`, the connection succeeded, and a database ping succeeded. The hostname is consistent with an Atlas deployment. No connection details were displayed.

## Phase 2 authentication, authorization & frontend integration

### Test suites

- `apps/api/test/health.test.ts` (3 tests): `/api/health`, `/api/ready` unavailable state without DB, JSON 404.
- `apps/api/test/user.model.test.ts` (5 tests): Mongoose `User` creation, email normalization, name trimming, unique `email` index (`11000`), role enum validation, bcrypt password hashing and verification, and exclusion of `passwordHash` from queries, `toJSON`, and serializers.
- `apps/api/test/auth.api.test.ts` (15 tests): `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/users/me`, `GET /api/admin/status`, JWT missing/invalid/expired/deleted-user handling, database-authoritative role checks (`fan` vs `admin`), public signup role escalation prevention, `seedAdmin` creation/idempotency/fan-protection/password validation, and HTTP `429` rate limiting.
- `scripts/verify-ui.mjs` (`npm run test:ui`): Playwright Chromium E2E checks across 360, 390, 768, 1024, and 1440 px viewports plus Phase 1 interactions and Phase 2 auth flows (unauthenticated `/profile` redirect to `/login`, `/signup`, reload persistence via `sessionStorage` + `/api/users/me`, sign out, and `/login`).

### Isolation & environment

Vitest API integration tests and `scripts/verify-ui.mjs` run against an isolated `MongoMemoryServer` database (`krikbuzz_test` / `krikbuzz_ui_test`, or `MONGODB_TEST_URI` when explicitly set) and never write destructive test records to the Atlas database configured in `.env`.

### Phase 2 results

- `npm test`: 3 test files passed, 23/23 tests passed.
- `npm run typecheck`: passed across `@krikbuzz/shared`, `@krikbuzz/api`, and `@krikbuzz/web`.
- `npm run lint`: passed with 0 errors and 0 warnings.
- `npm run build`: shared, API, and Vite web production builds succeeded.
- `npm run db:check`: `MongoDB ping succeeded.` against the configured Atlas URI.
- `npm run test:ui`: passed all responsive width checks, Phase 1 interactions, and Phase 2 signup/login/logout/session-persistence checks with 0 browser console errors.
- Note: `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` are not pre-populated in `.env` (left unconfigured for user-supplied secrets); `seedAdmin` was verified in Vitest integration tests rather than mutating the configured Atlas database.

## Phase 3 cricket engine, simulator & live scoreboard

### Test suites

- `apps/api/test/scoring.test.ts` (8 tests): cricket overs formatting from legal balls, run rate calculation, dot/single/four/six scoring, wides and no-balls without advancing `legalBalls`, byes and leg-byes without charging bowler runs, bowler wickets and run-outs on legal deliveries, innings completion (`all-out`, `overs-complete`, `target-chased`), and invalid delivery rejection.
- `apps/api/test/match.api.test.ts` (9 tests): `Ball` persistence and monotonic `seq`, duplicate `(matchId, seq)` index rejection (`11000`), scoreboard consistency with persisted balls, restart recovery from stored `lastSeq`, compensating rollback on transient match update failure, full two-innings lifecycle (`INNINGS_1 → INNINGS_BREAK → INNINGS_2 → COMPLETE → NEW_CYCLE`) without resetting `seq`, autonomous interval execution and concurrent-tick coalescing, `GET /api/matches`, `GET /api/matches/demo`, `GET /api/matches/demo/balls` with `since` and `limit` pagination, `400` invalid query/param handling, and `404` unknown match handling.
- `apps/api/test/resilience.test.ts` (4 tests): bounded exponential backoff with jitter, readiness state transitions across DB disconnection/reconnection (`/api/health` 200 vs `/api/ready` 503 and `/api/matches/demo` 503), simulator pause during database outage + automatic bounded reconnection + resumption without duplicate or reset sequences, and sequence preservation across full restart.
- `scripts/verify-ui.mjs` (`npm run test:ui`): verified `/match/demo` and `/match/coastal-vs-metro` against the live backend simulator across all 5 widths (`360`, `390`, `768`, `1024`, `1440`) with 0 browser console errors.

### Phase 3 results

- `npm test`: 6 test files passed, 45/45 tests passed.
- `npm run typecheck`: passed across `@krikbuzz/shared`, `@krikbuzz/api`, and `@krikbuzz/web`.
- `npm run lint`: passed with 0 errors and 0 warnings.
- `npm run build`: shared, API, and Vite web production builds succeeded.
- `npm run test:ui`: passed all routes, responsive widths, Phase 1 interactions, Phase 2 auth flows, and Phase 3 live scoreboard rendering with 0 browser console errors.
- Note: Automated match/simulator tests ran against isolated `MongoMemoryServer` (`krikbuzz_test` / `krikbuzz_ui_test`) rather than mutating the Atlas database in `.env`. 100-concurrent-user load testing has not been performed.

## Phase 4 real-time WebSocket delivery & replay

### Test suites

- `apps/api/test/ws.hub.test.ts` (6 tests): WebSocket upgrade validation (`matchId`, `since`, unknown match `404`), malformed/ping frame handling, multi-client live broadcast of persisted balls, suppression of broadcast when persistence fails, disconnect/reconnect replay (`since=100` -> `101..110` -> live `111`), and > 200 missed-ball paginated replay (`220` stored balls + concurrent live balls `221..223`) without gaps, duplicates, or out-of-order events.
- `apps/web/test/useLiveMatch.test.ts` (2 tests, `jsdom`): initial HTTP snapshot + WebSocket scoreboard/ball updates, duplicate event suppression, sequence gap detection triggering HTTP recovery, reconnect with `since=<lastSeq>`, and socket cleanup on unmount.
- `scripts/verify-ui.mjs` (`npm run test:ui`): opens two concurrent Playwright Chromium pages at `/match/demo`, verifies both display `LIVE`, and asserts both advance to the exact same live `Seq #` via WebSocket updates with 0 console errors.

### Multi-client manual / automated verification

Start the stack with `npm run dev`, open two browser windows at `http://localhost:5173/match/demo`, verify both display the `LIVE` badge and receive identical `Seq #` deliveries simultaneously. Temporarily stop or disconnect the network/client to observe `RECONNECTING` -> `LIVE` recovery without missing deliveries.

### Phase 4 results

- `npm test`: 8 test files passed, 53/53 tests passed.
- `npm run test:ui`: passed all routes, responsive widths, Phase 1–3 flows, and Phase 4 multi-client live WebSocket verification with 0 console errors.
- `npm run typecheck`, `npm run lint`, `npm run build`: all passed.

## Phase 5 predictions, scoring & live leaderboard

### Test suites

- `apps/api/test/predictions.test.ts` (4 tests): exact (`10`), adjacent (`3`), and miss (`0`) scoring; extras inclusion (`wide`, `no-ball`, `bye`, `leg-bye`); authenticated prediction submission, `401` unauthenticated rejection, `400` invalid bucket rejection, `409` duplicate and late rejection; pre-lock Crowd Pulse privacy (`buckets: null`, `percentages: null`, `aiPrediction: null`) and post-lock reveal; idempotent over settlement across simulator restarts; leaderboard ranking, pagination, `currentUserEntry` highlight, and zero leaked private fields; and WebSocket `prediction:locked`, `crowd:updated`, `prediction:settled`, `leaderboard:updated` events.
- `scripts/verify-ui.mjs` (`npm run test:ui`): signs up a verified fan user, locks in a real authenticated prediction in Live Stadium, confirms UI feedback, and verifies all routes, responsive widths, and multi-client live updates with 0 console errors.

### Phase 5 results

- `npm test`: 9 test files passed, 57/57 tests passed.
- `npm run test:ui`: passed with 0 browser console errors.
- `npm run typecheck`, `npm run lint`, `npm run build`: all passed.

## Phase 6 progression, Fan DNA, achievements & Rivalry Rooms

### Test suites

- `apps/api/test/predictions.rooms.test.ts` (6 tests): XP transaction idempotency (`11000` deduplication), daily login XP once per UTC calendar day, level threshold progression (`Rookie`–`Legend`), prediction submit (+5 XP) & settlement (+20/+8 XP) separate from leaderboard points, deterministic Fan DNA classification & minimum sample threshold (`< 3` -> `Rookie`), achievement duplicate prevention, Rivalry Room creation with unique 8-char invite codes, non-member `403` isolation, private leaderboard isolation, room leave with ownership transfer and empty room deletion, and authenticated private WebSocket events (`xp:updated`, `achievement:unlocked`, `fan-dna:updated`, `room:member-joined`, `room:leaderboard-updated`).
- `scripts/verify-ui.mjs` (`npm run test:ui`): verified authenticated Rivalry Room creation (`/rooms`), live prediction submission, and all routes across 5 widths with 0 console errors.

### Phase 6 results

- `npm test`: 10 test files passed, 63/63 tests passed.
- `npm run test:ui`: passed with 0 browser console errors.
- `npm run typecheck`, `npm run lint`, `npm run build`: all passed.

## Phase 7 AI Match Intelligence, Commentary & Moderated Chat

### Test suites

- `apps/api/test/ai.phase7.test.ts` (4 tests): asynchronous ball commentary generation without delaying WebSocket `"ball"` delivery, duplicate `{ matchId, seq }` prevention, deterministic fallback on Groq timeout/error, `commentary:generated` WS events; authenticated `POST /api/matches/:id/ask`, grounded DB context, unsupported-question refusal, prompt-injection resistance, Groq timeout fallback; authenticated `POST /api/matches/:id/chat`, `chat:message` WS broadcast, HTTP `422` toxic-content rejection without persistence or broadcast + private `chat:blocked` WS event, 5-messages/10s rate limit (`429`), fail-closed `503` when upstream Groq moderation fails; and Groq `CrowdVsAI` reasoning preserving statistical `bucket` without reading future balls.
- Note: All automated AI tests mock the Groq transport via `setGroqTransport` against isolated `MongoMemoryServer` (`krikbuzz_test`) and never invoke live Groq APIs or mutate Atlas data.

### Phase 7 results

- `npm test`: 11 test files passed, 67/67 tests passed.
- `npm run test:ui`: passed across `360`, `390`, `768`, `1024`, and `1440` viewports, mobile navigation, prediction, live chat, reactions, Ask the Match, Rivalry Rooms, signup, login, logout, reduced motion, and multi-client live WebSocket updates with 0 browser console errors.
- `npm run typecheck`: passed across `@krikbuzz/shared`, `@krikbuzz/api`, and `@krikbuzz/web`.
- `npm run lint`: passed with 0 errors and 0 warnings.
- `npm run build`: `@krikbuzz/shared`, `@krikbuzz/api`, and `@krikbuzz/web` production builds succeeded.

## Phase 8.1 Admin Simulation Controls & Match Operations

### Test suites

- `apps/api/test/groq.manager.test.ts` (6 tests): `Retry-After` and Groq `x-ratelimit-*` header parsing (`RPD`, `TPM`, `RPM`), multi-hour daily reset cooldown without premature half-open probes, TPM cooldown, malformed reset header fallback, global concurrency & priority queue scheduling, bounded capacity, duplicate coalescing, `seq`-keyed commentary batching, Crowd vs AI caching, Ask Match temporary unavailability notice, and fail-closed chat moderation.
- `apps/api/test/admin.ops.phase8_1.test.ts` (4 tests): `401` unauthenticated & `403` fan rejection across all admin simulation endpoints, seeded admin access, `STOPPED → RUNNING → PAUSED → RUNNING` transitions, duplicate-start `409` rejection, idempotent pause/resume, single persisted step + WebSocket broadcast, concurrent step `409` rejection, sequence continuity, and `503` behavior during MongoDB disconnection.
- `apps/web/test/adminAccess.test.tsx` (3 tests, `jsdom`): unauthenticated redirect to `/login`, non-admin fan restriction view, and authenticated admin `AdminOps` telemetry & control rendering.
- `scripts/verify-ui.mjs` (`npm run test:ui`): includes Playwright verification that a signed-in non-admin fan navigating to `/admin` sees `"Administrator access required"` with `0` console errors.

### Phase 8.1 results

- `npm test`: 14 test files passed, 81/81 tests passed.
- `npm run test:ui`: passed across `360`, `390`, `768`, `1024`, and `1440` viewports, mobile navigation, prediction, live chat, Ask the Match, Rivalry Rooms, `/admin` fan restriction check, signup/login/logout, reduced motion, and multi-client WS updates with `0` browser console errors.
- `npm run typecheck`: passed across `@krikbuzz/shared`, `@krikbuzz/api`, and `@krikbuzz/web`.
- `npm run lint`: passed with 0 errors and 0 warnings.
- `npm run build`: `@krikbuzz/shared`, `@krikbuzz/api`, and `@krikbuzz/web` production builds succeeded.

## Phase 8.2 Redis Infrastructure & Distributed Coordination

### Test suites

- `apps/api/test/redis.phase8_2.test.ts` (5 tests): Redis-disabled local development (`redis: "disabled"`, `/api/ready` reporting), simulated Redis startup outage and recovery without crashing the API, graceful `shutdown()`, two independent `MatchWebSocketHub` instances exchanging `ball`, `match`, `user`, and `room` events over shared Pub/Sub without rebroadcast loops, `eventId` deduplication, malformed message handling, strict user/room authorization, concurrent atomic chat/auth/ask rate limits + Redis-unavailable in-memory fallback, distributed `GroqRequestManager` concurrency/pacing/circuit-breaker sharing across two instances, and `SimulatorLeaseManager` acquire/renew/expiry/owner-only release.
- Run specifically via: `npx vitest run apps/api/test/redis.phase8_2.test.ts`

### Phase 8.2 results

- `npm test`: 15 test files passed, 86/86 tests passed (includes all 5 tests in `redis.phase8_2.test.ts`).
- `npm run test:ui`: passed across `360`, `390`, `768`, `1024`, and `1440` viewports, mobile navigation, prediction, live chat, Ask the Match, Rivalry Rooms, `/admin` fan restriction check, signup/login/logout, reduced motion, and multi-client WS updates with `0` browser console errors.
- `npm run typecheck`: passed across `@krikbuzz/shared`, `@krikbuzz/api`, and `@krikbuzz/web`.
- `npm run lint`: passed with 0 errors and 0 warnings.
- `npm run build`: `@krikbuzz/shared`, `@krikbuzz/api`, and `@krikbuzz/web` production builds succeeded.

## Phase 8.3 Multi-Instance Leader Election & Crash Recovery

### Test suites

- `apps/api/test/leader.election.phase8_3.test.ts` (5 multi-instance integration scenarios, mocked Redis transport `InMemoryRedisCluster` + `MongoMemoryServer`):
  - Node A acquires lease (`LEADER`, fence `#1`, `Match.fencingToken = 1`), Node B stays `FOLLOWER`, only A persists deliveries, both `MatchWebSocketHub` instances receive persisted balls via Pub/Sub, and `simulateSingleStep()` succeeds on A while returning `409` on follower B.
  - Silent crash / lease TTL expiry promotes Node B (`LEADER`, fence `#2`), resumes contiguously without resetting or replaying prior deliveries, rejects stale-leader MongoDB writes (`StaleLeaderError` with `expectedFencingToken: 1`), and preserves contiguous sequence across WebSocket `since=<seq>` reconnect replay + live streaming.
  - Redis outage during active leadership immediately halts deliveries (`PAUSED_REDIS_UNAVAILABLE`), then re-acquires leadership (`LEADER`, fence `#2`) and resumes monotonically once TTL expires and Redis recovers.
  - MongoDB outage during active lease halts deliveries cleanly without broadcasting unpersisted balls.
  - Graceful release on `externalLease.release('demo')` (plus owner-only release rejection against non-owners) allows immediate failover and verifies HTTP `POST /api/matches/demo/simulate` `409` on follower vs `200` after election.
- `apps/web/test/adminAccess.test.tsx` (4 `jsdom` tests): verifies redirect, fan restriction, leader telemetry rendering (`LEADER · Fence #3`), and disabled manual step/pause buttons on follower instances (`canSimulateLocally: false`).
- Limitation note: Because neither `redis-server` nor a running Docker daemon is installed locally, multi-instance Redis tests use `InMemoryRedisCluster` rather than an external live Redis daemon.

Run specifically via:

```sh
npx vitest run apps/api/test/leader.election.phase8_3.test.ts apps/web/test/adminAccess.test.tsx
```
