# Deployment

Intended targets are Vercel for the web application, Render or Railway for the API, MongoDB Atlas for persistence, and managed Redis for multi-instance WebSocket Pub/Sub, shared rate limiting, and AI coordination.

## Build & Start

- Build all workspaces: `npm ci && npm run build`
- Start API: `npm run start -w @krikbuzz/api` (web output resides in `apps/web/dist`)
- Configure `PORT`, `CLIENT_URL`, `MONGODB_URI`, `JWT_SECRET`, and (for multi-instance API deployments) `REDIS_URL`, `REDIS_CONNECT_TIMEOUT_MS`, `REDIS_COMMAND_TIMEOUT_MS`, and `REDIS_MAX_RECONNECT_ATTEMPTS`.
- Never commit real `MONGODB_URI`, `JWT_SECRET`, `GROQ_API_KEY`, or `REDIS_URL` credentials into source control or documentation.

## Redis Deployment & Failure Behavior

- **Local development without Redis**: Leave `REDIS_URL` unset. `/api/ready` reports `redis: "disabled"` and `pubsub: "disabled"`, WebSocket events stay local, rate limits fall back cleanly to per-process memory windows, and Groq coordination uses local `GroqRequestManager` controls.
- **Managed Redis (multi-instance)**: Supply `REDIS_URL` (`redis://...` or TLS `rediss://...`). The API initializes separate command, Pub/Sub publish, and Pub/Sub subscribe `ioredis` clients with bounded exponential-backoff reconnects (`REDIS_MAX_RECONNECT_ATTEMPTS`).
- **Outage resilience**: If Redis becomes unreachable at startup or runtime, the API remains running (`redis: "unavailable"` in `/api/ready`), distributed simulation pauses safely (`PAUSED_REDIS_UNAVAILABLE`) so uncoordinated nodes cannot diverge, auth/chat/ask rate limits fall back to per-process in-memory windows (never failing open to unlimited traffic), and chat AI moderation preserves fail-closed `HTTP 503` if Groq cannot verify a message.
- **Multi-instance simulator leader election (Phase 8.3)**: Configure optional lease tuning via `SIMULATOR_LEASE_TTL_MS` (default `10000`), `SIMULATOR_LEASE_RENEW_INTERVAL_MS` (default `3000`), and `SIMULATOR_FOLLOWER_RETRY_INTERVAL_MS` (default `2500`). Only the API instance holding the Redis fenced lease and highest MongoDB `Match.fencingToken` runs the continuous simulator and publishes `ball` events to `krikbuzz:ws:events`; all other API replicas run as `FOLLOWER` nodes serving reads, WebSocket subscribers, user routes, and rejecting manual simulation steps (`HTTP 409`).
- **Multi-instance local run example**: Start two API instances sharing `MONGODB_URI` and `REDIS_URL` on separate ports (`PORT=5001` and `PORT=5002`); inspect `/api/admin/matches/demo/status` on both ports to observe `LEADER` vs `FOLLOWER` and automatic lease handover when the leader stops.
