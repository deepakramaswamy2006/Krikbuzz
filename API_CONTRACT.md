# API contract

## Implemented (Phase 0 & Phase 2)

### Health & readiness

- `GET /api/health` returns HTTP `200` and `{"status":"ok"}`.
- `GET /api/ready` returns HTTP `200` (or `503` when MongoDB is unavailable) with `{"database":"connected"|"unavailable","redis":"disabled"|"connecting"|"connected"|"unavailable","redisLatencyMs":number|null,"pubsub":"disabled"|"active"|"inactive"}`.

### Authentication & Profile (Phase 2)

#### `POST /api/auth/signup`

Creates a public fan account (`role` is always forced to `"fan"` regardless of request body). Rate-limited per IP.

Request:
```json
{
  "name": "Fan",
  "email": "fan@example.com",
  "password": "secure-password"
}
```

Response (`201 Created`):
```json
{
  "token": "jwt-token",
  "user": {
    "id": "user-id",
    "name": "Fan",
    "email": "fan@example.com",
    "role": "fan"
  }
}
```

Errors:
- `400` Validation failed (`{ "error": "...", "fieldErrors": { ... } }`)
- `409` Duplicate email (`{ "error": "An account with this email already exists." }`)
- `429` Rate limit exceeded
- `503` Database unavailable

#### `POST /api/auth/login`

Authenticates an existing fan or administrator account. Rate-limited per IP.

Request:
```json
{
  "email": "fan@example.com",
  "password": "secure-password"
}
```

Response (`200 OK`):
```json
{
  "token": "jwt-token",
  "user": {
    "id": "user-id",
    "name": "Fan",
    "email": "fan@example.com",
    "role": "fan"
  }
}
```

Errors:
- `400` Validation failed
- `401` Generic invalid credentials (`{ "error": "Invalid email or password." }`) — never reveals whether the email exists
- `429` Rate limit exceeded
- `503` Database unavailable

#### `GET /api/users/me`

Requires `Authorization: Bearer <token>`. Loads the authenticated user from MongoDB and returns safe profile fields (never `passwordHash`).

Response (`200 OK`):
```json
{
  "user": {
    "id": "user-id",
    "name": "Fan",
    "email": "fan@example.com",
    "role": "fan",
    "xp": 0,
    "level": 1
  }
}
```

Errors:
- `401` Missing, malformed, invalid, or expired Bearer token (or user no longer exists)
- `503` Database unavailable

#### `GET /api/admin/status`

Requires `Authorization: Bearer <token>` and database `role === "admin"` (`requireAuth` + `requireAdmin`).

Response (`200 OK`):
```json
{
  "status": "ok",
  "role": "admin"
}
```

Errors:
- `401` Unauthenticated
- `403` Authenticated user does not have `admin` role (`{ "error": "Forbidden" }`)

### Matches & Ball Replay (Phase 3)

#### `GET /api/matches`

Returns available matches with the `demo` match listed first.

Response (`200 OK`):
```json
{
  "matches": [
    {
      "matchId": "demo",
      "title": "Coastal Strikers vs Metro Titans",
      "status": "INNINGS_1",
      "format": "T20",
      "venue": "Harbour Oval",
      "maxOvers": 20,
      "team1": { "name": "Coastal Strikers", "shortName": "CST" },
      "team2": { "name": "Metro Titans", "shortName": "MTT" },
      "currentInnings": 1,
      "battingTeam": "Coastal Strikers",
      "bowlingTeam": "Metro Titans",
      "runs": 24,
      "wickets": 1,
      "legalBalls": 15,
      "overs": "2.3",
      "runRate": 9.6,
      "target": null,
      "inningsHistory": [],
      "currentBatters": [],
      "currentBowler": null,
      "simulationCycle": 1,
      "lastSeq": 16,
      "startedAt": "2026-12-27T04:00:00.000Z",
      "updatedAt": "2026-12-27T04:00:40.000Z"
    }
  ]
}
```

#### `GET /api/matches/:id`

Returns the current match scoreboard state and up to 12 most recent balls for the current simulation cycle (ordered ascending by `seq`).

Response (`200 OK`):
```json
{
  "match": {
    "matchId": "demo",
    "status": "INNINGS_1",
    "currentInnings": 1,
    "battingTeam": "Coastal Strikers",
    "bowlingTeam": "Metro Titans",
    "runs": 24,
    "wickets": 1,
    "legalBalls": 15,
    "overs": "2.3",
    "runRate": 9.6,
    "target": null
  },
  "recentBalls": []
}
```

Errors:
- `400` Invalid match ID format
- `404` Match not found
- `503` Database unavailable

#### `GET /api/matches/:id/balls?since=<seq>&limit=<limit>`

Returns deliveries for `matchId` with `seq > since`, sorted in ascending `seq` order.

Query parameters:
- `since`: optional non-negative integer, defaults to `0`.
- `limit`: optional integer `1..200`, defaults to `100`.

Pagination & reconnect replay semantics:
- Clients store the highest `seq` processed and pass `?since=<lastSeq>&limit=100`.
- If `balls.length === limit`, additional deliveries remain; update `since = balls[balls.length - 1].seq` and repeat until `balls.length < limit`.
- This guarantees zero skipped deliveries across reconnects and bounded response sizes.

Exact response (`200 OK`):
```json
{
  "balls": []
}
```

Errors:
- `400` Invalid `since` or `limit` query parameter, or invalid match ID
- `404` Match not found
- `503` Database unavailable

### WebSocket Live Stream & Replay (Phase 4)

#### `GET /ws?matchId=<id>&since=<seq>` (WebSocket Upgrade)

Streams real-time persisted deliveries for a match, with seamless historical replay from `since` before transitioning to live events.

Query parameters:
- `matchId` (required): valid match identifier (`^[a-zA-Z0-9_-]{1,64}$`, e.g., `demo`).
- `since` (optional, default `0`): non-negative integer sequence number. Delivers every persisted ball with `seq > since` in ascending order.

Upgrade rejection responses:
- `400` Missing or invalid `matchId` or `since`
- `404` Unknown path or match not found
- `503` Database unavailable or connection limit reached

Event contract (`type: "ball"`):
```json
{
  "type": "ball",
  "seq": 123,
  "ball": {
    "matchId": "demo",
    "seq": 123,
    "innings": 1,
    "over": 20,
    "ball": 3,
    "battingTeam": "Coastal Strikers",
    "bowlingTeam": "Metro Titans",
    "batter": "Dev Arman",
    "bowler": "Neel Mercer",
    "runs": 4,
    "batterRuns": 4,
    "extras": 0,
    "extraType": "none",
    "isLegal": true,
    "isWicket": false,
    "wicketType": "none",
    "commentaryInput": "Neel Mercer to Dev Arman, FOUR! Cracked through the covers.",
    "timestamp": "2026-12-27T04:00:00.000Z",
    "simulationCycle": 1
  }
}
```

Heartbeats:
- Server sends WebSocket `ping` frames every 30s and terminates unresponsive connections that miss a `pong`.
- Clients may also send `{"type":"ping"}` JSON frames and receive `{"type":"pong"}`.

Phase 5 WebSocket events (emitted to live subscribers):
- `prediction:locked`: `{ type: "prediction:locked", matchId, simulationCycle, innings, over, lockedCount, crowd }`
- `prediction:settled`: `{ type: "prediction:settled", matchId, simulationCycle, innings, over, actualRuns, actualBucket, settledCount, aiPrediction }`
- `leaderboard:updated`: `{ type: "leaderboard:updated", matchId, simulationCycle, entries }`
- `crowd:updated`: `{ type: "crowd:updated", crowd }` (`buckets`, `percentages`, and `aiPrediction` remain `null` until `locked === true`)

### Predictions, Crowd Pulse & Leaderboard (Phase 5)

- `POST /api/matches/:id/predictions` (`Authorization: Bearer <token>`): submits `{ innings: 1 | 2, over: <0-indexed>, bucket: "0-5" | "6-10" | "11+" }`. Returns `201 { prediction }`, `401` if unauthenticated, `400` on invalid input, or `409` if duplicate or over already started.
- `GET /api/matches/:id/predictions/me` (`Authorization: Bearer <token>`): returns `{ predictions }` for the authenticated user in the current (or `?cycle=`) simulation cycle.
- `GET /api/matches/:id/predictions/crowd?innings=<1|2>&over=<n>`: returns `{ matchId, simulationCycle, innings, over, locked, totalPredictions, buckets, percentages, aiPrediction }`. Before lock (`locked: false`), `buckets`, `percentages`, and `aiPrediction` are strictly `null`.
- `GET /api/matches/:id/leaderboard?page=<1>&limit=<20>`: returns `{ matchId, page, limit, totalUsers, entries, currentUserEntry }` sorted by `totalPoints DESC, correctPredictions DESC, totalPredictions DESC`. Never exposes user emails or password hashes.

### Progression, Fan DNA, Achievements & Rivalry Rooms (Phase 6)

- `GET /api/users/me/progression` (`Authorization: Bearer <token>`): returns `{ progression, recentTransactions, fanDna, achievements, predictionHistory }`.
- `GET /api/rooms` (`Authorization: Bearer <token>`): lists Rivalry Rooms the authenticated user belongs to (`{ rooms }`).
- `POST /api/rooms` (`Authorization: Bearer <token>`): creates a private room (`{ name, matchId }`) with a cryptographically generated 8-character `inviteCode`.
- `POST /api/rooms/join` (`Authorization: Bearer <token>`): joins a room using `{ inviteCode }`.
- `GET /api/rooms/:id` (`Authorization: Bearer <token>`): returns `{ room, members, leaderboard }` (returns `403` to non-members).
- `POST /api/rooms/:id/leave` (`Authorization: Bearer <token>`): removes membership (transfers ownership if needed or deletes empty rooms).
- `GET /api/rooms/:id/leaderboard` (`Authorization: Bearer <token>`): returns `{ roomId, matchId, champion, entries }` scoped strictly to room members (`403` to non-members).

Phase 6 WebSocket events (routed exclusively to authenticated user / room-member sockets via `{ type: "auth", token }`):
- `xp:updated`: `{ type: "xp:updated", userId, xp, level, title, delta, reason, progress }`
- `level:up`: `{ type: "level:up", userId, previousLevel, newLevel, title, xp }`
- `achievement:unlocked`: `{ type: "achievement:unlocked", userId, achievement }`
- `fan-dna:updated`: `{ type: "fan-dna:updated", userId, fanDna }`
- `room:member-joined`: `{ type: "room:member-joined", roomId, member, memberCount }`
- `room:leaderboard-updated`: `{ type: "room:leaderboard-updated", roomId, matchId, champion, entries }`

### AI Commentary, Ask the Match & Moderated Chat (Phase 7)

- `GET /api/matches/:id/commentary?limit=<20>`: returns persisted AI commentary for the match's current simulation cycle (`{ commentary: BallCommentaryView[] }`), ordered chronologically.
- `POST /api/matches/:id/ask` (`Authorization: Bearer <token>`): accepts `{ question }` (`3..200` chars). Retrieves verified match facts, recent balls (max 10), and locked AI prediction before responding with `{ answer, grounded, source }`. Refuses prompt-injection or out-of-scope questions cleanly (`grounded: false`).
- `GET /api/matches/:id/chat?limit=<50>`: returns accepted chat messages (`{ messages: ChatMessageView[] }`) ordered chronologically.
- `POST /api/matches/:id/chat` (`Authorization: Bearer <token>`): accepts `{ text, clientRequestId? }` (`1..280` chars). Enforces per-user rate limit (`5` messages per `10` seconds -> HTTP `429`), pre-persistence moderation (`422 { error, reason }` on harmful/abusive content, never persisted or broadcast), fail-closed `503` if upstream Groq moderation fails when configured, and returns `201 { message }` (or `200` on duplicate `clientRequestId`).

Phase 7 WebSocket events:
- `commentary:generated`: `{ type: "commentary:generated", matchId, seq, commentary, source }` (broadcast to match subscribers)
- `chat:message`: `{ type: "chat:message", matchId, message }` (broadcast to match subscribers after moderation & persistence)
- `chat:blocked`: `{ type: "chat:blocked", matchId, reason }` (delivered privately to originating authenticated user sockets)

### Admin Simulation Controls & Match Operations (Phases 8.1 & 8.3)

All endpoints below require `Authorization: Bearer <token>` AND a database-verified `admin` role (`requireAuth` + `requireAdmin`): returns `401` when unauthenticated, `403` for non-admin users (`fan`), `400` on invalid match identifiers, `404` on unknown match, `503` if MongoDB is disconnected (or Redis coordination is unavailable during manual distributed steps), and `409` on invalid state transitions, concurrent step contention, or follower-node simulation/pause/resume attempts in distributed mode.

- `GET /api/admin/matches/:id/status`: returns `{ matchId, title, matchStatus, currentInnings, runs, wickets, overs, runRate, target, simulationCycle, lastSeq, simulatorState, internalSimulatorState, intervalMs, inFlight, mongoConnected, mongoState, redisState, redisPubSubState, instanceId, leadershipState, leaseOwner, fencingToken, leaseExpiresAt, lastLeaseRenewalAt, canSimulateLocally, lastFailureReason, leadershipHistory, wsSubscribers, aiCircuitState, aiCircuitReason, aiCircuitCooldownRemainingMs, recentEvents }`.
- `POST /api/admin/matches/:id/start`: starts the local match simulator (`STOPPED → RUNNING`; enters `LEADER` or `FOLLOWER` election in distributed mode). Duplicate calls when already started return `409`.
- `POST /api/admin/matches/:id/pause`: idempotently pauses the active simulator (`RUNNING → PAUSED`, preserving sequence/innings/score). Returns `409` if called on a distributed `FOLLOWER`. Repeated leader calls return `200 { action: "pause", changed: false, status }`.
- `POST /api/admin/matches/:id/resume`: idempotently resumes paused simulation (`PAUSED → RUNNING`, `200 { action: "resume", changed, status }`; returns `409` if `STOPPED` or on a distributed `FOLLOWER`).
- `POST /api/matches/:id/simulate`: triggers a single persisted simulation delivery (or lifecycle transition) with MongoDB fencing validation, publishing `"ball"` over WebSocket strictly after persistence. Rejects concurrent in-flight steps or distributed `FOLLOWER` nodes with `409`.
- `GET /api/admin/ai-metrics`: returns non-secret Groq request manager metrics, Redis status, rate-limit telemetry, and circuit-breaker state.
