# Database schema

## Implemented collections (Phase 2)

### `users`

Stores authenticated fan and administrator accounts in MongoDB Atlas.

| Field | Type | Constraints / Defaults |
| --- | --- | --- |
| `_id` | `ObjectId` | Primary key |
| `name` | `String` | Required, trimmed, 2–40 chars |
| `email` | `String` | Required, trimmed, lowercase-normalized, valid email |
| `passwordHash` | `String` | Required, bcrypt hash (`select: false`, excluded from `toJSON`/`toObject` and serializers) |
| `role` | `String` | Enum `['fan', 'admin']`, defaults to `'fan'` |
| `avatarUrl` | `String` | Optional, trimmed |
| `favouriteTeam` | `String` | Optional, trimmed, max 60 chars |
| `xp` | `Number` | Required, integer ≥ 0, defaults to `0` |
| `level` | `Number` | Required, integer ≥ 1, defaults to `1` |
| `createdAt` | `Date` | Mongoose `timestamps: true` |
| `updatedAt` | `Date` | Mongoose `timestamps: true` |

#### Indexes on `users`

- `{ email: 1 }` with `{ unique: true }` — enforces case-insensitive email uniqueness after lowercase normalization and triggers MongoDB duplicate-key error `11000` on concurrent duplicate inserts.

### `matches` (Phase 3)

Stores live and historical match state. The always-live demo match uses the fixed identifier `demo`.

| Field | Type | Constraints / Defaults |
| --- | --- | --- |
| `matchId` | `String` | Required, unique (`demo` for the continuous simulator) |
| `title` | `String` | Required (e.g. `Coastal Strikers vs Metro Titans`) |
| `status` | `String` | Enum `['INNINGS_1', 'INNINGS_BREAK', 'INNINGS_2', 'COMPLETE']` |
| `format` | `String` | Required (`T20`) |
| `venue` | `String` | Required (`Harbour Oval`) |
| `maxOvers` | `Number` | Integer 1–50, default `20` |
| `team1`, `team2` | `Object` | `{ name, shortName }` |
| `currentInnings` | `Number` | `1` or `2` |
| `battingTeam`, `bowlingTeam` | `String` | Active innings teams |
| `runs` | `Number` | Current innings runs (`>= 0`) |
| `wickets` | `Number` | Current innings wickets (`0..10`) |
| `legalBalls` | `Number` | Legal deliveries bowled in current innings (`>= 0`) |
| `overs` | `String` | Cricket overs formatted from `legalBalls` (e.g. `14.2`) |
| `runRate` | `Number` | `runs / (legalBalls / 6)` rounded to 2 decimal places |
| `target` | `Number \| null` | `null` in innings 1, `innings1.runs + 1` in innings 2 |
| `inningsHistory` | `Array` | Completed innings summaries |
| `currentBatters` | `Array` | Active batter crease stats (`name`, `runs`, `balls`, `fours`, `sixes`, `onStrike`) |
| `bowlerStats`, `currentBowlerName` | `Array / String` | Current innings bowler figures and active bowler |
| `simulationCycle` | `Number` | Cycle counter (`>= 1`), increments on each `NEW_CYCLE` |
| `lastSeq` | `Number` | Monotonic last persisted ball sequence (`>= 0`), never resets |
| `fencingToken` | `Number` | Monotonic leadership generation stamped by active leader (default `0`) |
| `leaderInstanceId` | `String \| null` | Instance ID of current/last distributed simulator leader (default `null`) |
| `startedAt`, `updatedAt` | `Date` | Cycle start timestamp and Mongoose `updatedAt` |

#### Indexes on `matches`

- `{ matchId: 1 }` with `{ unique: true }`
- `{ status: 1, updatedAt: -1 }`

### `balls` (Phase 3)

Persists every simulated delivery as an immutable sequence record.

| Field | Type | Constraints / Defaults |
| --- | --- | --- |
| `matchId` | `String` | Required |
| `seq` | `Number` | Required (`>= 1`), monotonically increasing across cycles |
| `innings` | `Number` | `1` or `2` |
| `over` | `Number` | 0-indexed over number (`Math.floor(legalBallsBefore / 6)`) |
| `ball` | `Number` | 1-indexed ball slot in over (`(legalBallsBefore % 6) + 1`) |
| `battingTeam`, `bowlingTeam` | `String` | Teams for the delivery |
| `batter`, `bowler` | `String` | Striker and bowler |
| `runs` | `Number` | Total delivery runs (`batterRuns + extras`) |
| `batterRuns` | `Number` | Runs credited to batter (`0..6`) |
| `extras` | `Number` | Extra runs awarded (`>= 0`) |
| `extraType` | `String` | Enum `['none', 'wide', 'no-ball', 'bye', 'leg-bye']` |
| `isLegal` | `Boolean` | `false` for `wide` and `no-ball`; `true` for `none`, `bye`, `leg-bye` |
| `isWicket` | `Boolean` | Whether a dismissal occurred |
| `wicketType` | `String` | Enum `['none', 'bowled', 'caught', 'lbw', 'run-out', 'stumped', 'hit-wicket']` |
| `dismissedBatter` | `String` | Present when `isWicket === true` |
| `commentaryInput` | `String` | Structured event summary |
| `timestamp` | `Date` | Delivery persistence timestamp |
| `simulationCycle` | `Number` | Cycle number in which the ball was bowled |

#### Indexes on `balls`

- `{ matchId: 1, seq: 1 }` with `{ unique: true }` — prevents duplicate sequence numbers and supports fast `since` replay queries.
- `{ matchId: 1, simulationCycle: 1, seq: -1 }` — supports bounded recent-delivery queries for the scoreboard without scanning historical balls.

### `predictions` (Phase 5)

Stores fan over predictions (`0-5`, `6-10`, `11+`) per match cycle, innings, and 0-indexed over.

| Field | Type | Constraints / Defaults |
| --- | --- | --- |
| `matchId` | `String` | Required |
| `simulationCycle` | `Number` | Required (`>= 1`) |
| `userId` | `ObjectId` | Ref `User`, required |
| `innings` | `Number` | `1` or `2` |
| `over` | `Number` | 0-indexed over (`>= 0`) |
| `bucket` | `String` | Enum `['0-5', '6-10', '11+']` |
| `status` | `String` | Enum `['OPEN', 'LOCKED', 'SETTLED']`, default `'OPEN'` |
| `actualRuns` | `Number \| null` | Populated upon settlement |
| `pointsAwarded` | `Number \| null` | `10` (exact), `3` (adjacent), `0` (miss) |
| `createdAt`, `lockedAt`, `settledAt` | `Date` | Lifecycle timestamps |

#### Indexes on `predictions`

- `{ matchId: 1, simulationCycle: 1, userId: 1, innings: 1, over: 1 }` (`unique: true`) — enforces one prediction per user per cycle, innings, and over.
- `{ matchId: 1, simulationCycle: 1, innings: 1, over: 1, status: 1 }` — fast over locking and settlement.
- `{ matchId: 1, userId: 1, createdAt: -1 }` — fast personal prediction history queries.

### `overPredictionStates`, `aiOverPredictions`, `userMatchStats` (Phase 5)

- `overPredictionStates`: unique `{ matchId: 1, simulationCycle: 1, innings: 1, over: 1 }`; tracks `status` (`OPEN` / `LOCKED` / `SETTLED`), `actualRuns`, `actualBucket`, `settledCount` for idempotent settlement.
- `aiOverPredictions`: unique `{ matchId: 1, simulationCycle: 1, innings: 1, over: 1 }`; stores statistical AI bucket, reasoning, `predictedAt`, and settled outcome.
### `userMatchStats`, `xpTransactions`, `userProgressions`, `userAchievements` (Phases 5–6)

- `userMatchStats`: unique `{ matchId: 1, userId: 1 }`, plus `{ matchId: 1, totalPoints: -1, correctPredictions: -1, totalPredictions: -1, userId: 1 }` for paginated match leaderboards. Prediction points are tracked separately from `users.xp`.
- `xpTransactions`: unique `{ userId: 1, referenceId: 1 }` for idempotent XP awards (`prediction_submitted`, `prediction_exact`, `prediction_adjacent`, `daily_login`, `rivalry_challenge`) and `{ userId: 1, createdAt: -1 }`.
- `userProgressions`: unique `{ userId: 1 }`; stores deterministic Fan DNA classification (`Rookie`, `Oracle`, `Risk Taker`, `Specialist`, `Clutch King`), explanation, accuracy, and streak stats.
- `userAchievements`: unique `{ userId: 1, code: 1 }` and `{ userId: 1, unlockedAt: -1 }`; tracks unlocked achievements and timestamps.

### `rivalryRooms` & `rivalryRoomMembers` (Phase 6)

- `rivalryRooms`: unique `{ inviteCode: 1 }` (8-char unpredictable code), `{ matchId: 1, createdAt: -1 }`; stores `name`, `matchId`, `inviteCode`, `ownerId`, `memberCount`.
- `rivalryRoomMembers`: unique `{ roomId: 1, userId: 1 }` and `{ userId: 1, joinedAt: -1 }`; enforces room membership and `owner` / `member` roles.

### `aiCommentaries`, `chatMessages` & `aiLogs` (Phase 7)

- `aiCommentaries`: unique `{ matchId: 1, seq: 1 }`, `{ matchId: 1, simulationCycle: 1, seq: -1 }`; stores `matchId`, `seq`, `simulationCycle`, `innings`, `over`, `ball`, `commentary`, `source` (`groq` | `fallback`), `createdAt`.
- `chatMessages`: `{ matchId: 1, createdAt: -1 }` and partial unique `{ matchId: 1, userId: 1, clientRequestId: 1 }`; stores only accepted moderated messages (`userId`, `userName`, `text`, `moderationStatus`, `moderationProvider`, `clientRequestId`).
- `aiLogs`: `{ feature: 1, createdAt: -1 }`; stores non-secret latency and status metrics (`feature`, `matchId`, `provider`, `status`, `latencyMs`, `seq`).

## Data integrity and lifecycle

- Keep the demo match identifier fixed at `demo`.
- Allocate ball sequence numbers monotonically across simulation cycles. A unique `(matchId, seq)` index prevents duplicate sequence entries.
- Use a unique `(userId, matchId, innings, over)` index for predictions and `(matchId, innings, over)` for over states.
- Index match chat by match ID and creation time (`{ matchId: 1, createdAt: -1 }`) for paginated reads.
- Index match standings by match ID and descending prediction points.
- Use unique transaction identifiers for XP awards and unique user/achievement pairs for awards.
- Update prediction outcomes, aggregates and awards together in a MongoDB transaction or conditional atomic update so repeated settlement leaves totals unchanged.
