# Project specification

Krikbuzz Live is a premium cricket fan arena for simulated live matches, fan predictions, grounded AI explanations and social competition.

## Scope

The product includes Match Hub, Live Stadium, Fan Arena, AI Match Desk, Fan Zone, My Profile and private Rivalry Rooms. All simulated matches must be clearly labelled SIMULATED LIVE MATCH. Fictional players and events must never be presented as real cricket.

The competition contract is recorded in API_CONTRACT.md. MongoDB is the persistent source of truth. Prediction points and XP remain separate. AI explanations use verified match facts, and live delivery must not wait for AI.

## Delivery

Work proceeds in phases with explicit approval between phases. Phase 0 establishes the monorepo, application shell, API health, database connectivity and documentation. Subsequent phases cover UI, accounts, simulation, realtime delivery, predictions, AI, social features, rooms and deployment. The final target includes measured delivery reliability with 100 connected clients.

## Phase 1, Phase 2 & Phase 3 status

The responsive Phase 1 interface covers the requested screens using clearly labelled fictional fixtures. Phase 2 connects real MongoDB-backed accounts, bcrypt password hashing, JWT Bearer authentication, role-based authorization (`fan` / `admin`), explicit admin seeding, protected profile loading (`/api/users/me`), and real `/signup`, `/login`, and logout flows.

Phase 3 adds the persistent cricket scoring engine (`apps/api/src/engine/scoring.ts`), MongoDB `Match` and `Ball` models with unique `(matchId, seq)` indexing, the continuously running `demo` match simulator (`INNINGS_1 → INNINGS_BREAK → INNINGS_2 → COMPLETE → NEW_CYCLE`), `GET /api/matches`, `GET /api/matches/:id`, `GET /api/matches/:id/balls?since=<seq>`, and Live Stadium backend polling integration.

Local interactions for predictions, chat and reactions, room creation and joining, sample AI answers, and leaderboard widgets remain Phase 1 UI previews. WebSocket realtime delivery, live predictions, AI services, and leaderboard calculations await Phases 4–8.
