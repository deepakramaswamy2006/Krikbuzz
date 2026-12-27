import { z } from 'zod';

export const healthResponseSchema = z.object({ status: z.literal('ok') });
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const userRoleSchema = z.enum(['fan', 'admin']);
export type UserRole = z.infer<typeof userRoleSchema>;

export const signupRequestSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Enter at least two characters for your name.')
    .max(40, 'Name must be 40 characters or fewer.'),
  email: z
    .string()
    .trim()
    .email('Enter a valid email address.')
    .transform((value) => value.toLowerCase()),
  password: z
    .string()
    .min(8, 'Use at least eight characters.')
    .max(128, 'Password must be 128 characters or fewer.')
    .refine((value) => value.trim().length >= 8, 'Password cannot be only whitespace.'),
});
export type SignupRequest = z.infer<typeof signupRequestSchema>;

export const loginRequestSchema = z.object({
  email: z
    .string()
    .trim()
    .email('Enter a valid email address.')
    .transform((value) => value.toLowerCase()),
  password: z.string().min(1, 'Enter your password.').max(128),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const publicUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: userRoleSchema,
});
export type PublicUser = z.infer<typeof publicUserSchema>;

export const authResponseSchema = z.object({
  token: z.string(),
  user: publicUserSchema,
});
export type AuthResponse = z.infer<typeof authResponseSchema>;

export const userProfileSchema = publicUserSchema.extend({
  avatarUrl: z.string().optional(),
  favouriteTeam: z.string().optional(),
  xp: z.number().int().nonnegative(),
  level: z.number().int().min(1),
});
export type UserProfile = z.infer<typeof userProfileSchema>;

export const profileResponseSchema = z.object({
  user: userProfileSchema,
});
export type ProfileResponse = z.infer<typeof profileResponseSchema>;

export const apiErrorSchema = z.object({
  error: z.string(),
  fieldErrors: z.record(z.string(), z.string()).optional(),
});
export type ApiErrorResponse = z.infer<typeof apiErrorSchema>;

export const matchStatusSchema = z.enum([
  'INNINGS_1',
  'INNINGS_BREAK',
  'INNINGS_2',
  'COMPLETE',
]);
export type MatchStatus = z.infer<typeof matchStatusSchema>;

export const extraTypeSchema = z.enum(['none', 'wide', 'no-ball', 'bye', 'leg-bye']);
export type ExtraType = z.infer<typeof extraTypeSchema>;

export const wicketTypeSchema = z.enum([
  'none',
  'bowled',
  'caught',
  'lbw',
  'run-out',
  'stumped',
  'hit-wicket',
]);
export type WicketType = z.infer<typeof wicketTypeSchema>;

export const teamInfoSchema = z.object({
  name: z.string(),
  shortName: z.string(),
});
export type TeamInfo = z.infer<typeof teamInfoSchema>;

export const batterScoreSchema = z.object({
  name: z.string(),
  runs: z.number().int().nonnegative(),
  balls: z.number().int().nonnegative(),
  fours: z.number().int().nonnegative(),
  sixes: z.number().int().nonnegative(),
  onStrike: z.boolean(),
});
export type BatterScore = z.infer<typeof batterScoreSchema>;

export const bowlerScoreSchema = z.object({
  name: z.string(),
  legalBalls: z.number().int().nonnegative(),
  overs: z.string(),
  runsConceded: z.number().int().nonnegative(),
  wickets: z.number().int().nonnegative(),
});
export type BowlerScore = z.infer<typeof bowlerScoreSchema>;

export const inningsSummarySchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  battingTeam: z.string(),
  bowlingTeam: z.string(),
  runs: z.number().int().nonnegative(),
  wickets: z.number().int().min(0).max(10),
  legalBalls: z.number().int().nonnegative(),
  overs: z.string(),
  runRate: z.number().nonnegative(),
});
export type InningsSummary = z.infer<typeof inningsSummarySchema>;

export const ballSchema = z.object({
  matchId: z.string(),
  seq: z.number().int().min(1),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().nonnegative(),
  ball: z.number().int().min(1),
  battingTeam: z.string(),
  bowlingTeam: z.string(),
  batter: z.string(),
  bowler: z.string(),
  runs: z.number().int().nonnegative(),
  batterRuns: z.number().int().nonnegative(),
  extras: z.number().int().nonnegative(),
  extraType: extraTypeSchema,
  isLegal: z.boolean(),
  isWicket: z.boolean(),
  wicketType: wicketTypeSchema,
  dismissedBatter: z.string().optional(),
  commentaryInput: z.string(),
  timestamp: z.string(),
  simulationCycle: z.number().int().min(1),
});
export type BallEvent = z.infer<typeof ballSchema>;

export const matchDetailSchema = z.object({
  matchId: z.string(),
  title: z.string(),
  status: matchStatusSchema,
  format: z.string(),
  venue: z.string(),
  maxOvers: z.number().int().min(1).max(50),
  team1: teamInfoSchema,
  team2: teamInfoSchema,
  currentInnings: z.union([z.literal(1), z.literal(2)]),
  battingTeam: z.string(),
  bowlingTeam: z.string(),
  runs: z.number().int().nonnegative(),
  wickets: z.number().int().min(0).max(10),
  legalBalls: z.number().int().nonnegative(),
  overs: z.string(),
  runRate: z.number().nonnegative(),
  target: z.number().int().positive().nullable(),
  inningsHistory: z.array(inningsSummarySchema),
  currentBatters: z.array(batterScoreSchema),
  currentBowler: bowlerScoreSchema.nullable(),
  simulationCycle: z.number().int().min(1),
  lastSeq: z.number().int().nonnegative(),
  startedAt: z.string(),
  updatedAt: z.string(),
});
export type MatchDetail = z.infer<typeof matchDetailSchema>;

export const matchListResponseSchema = z.object({
  matches: z.array(matchDetailSchema),
});
export type MatchListResponse = z.infer<typeof matchListResponseSchema>;

export const matchDetailResponseSchema = z.object({
  match: matchDetailSchema,
  recentBalls: z.array(ballSchema),
});
export type MatchDetailResponse = z.infer<typeof matchDetailResponseSchema>;

export const ballsResponseSchema = z.object({
  balls: z.array(ballSchema),
});
export type BallsResponse = z.infer<typeof ballsResponseSchema>;

export const wsBallEventSchema = z.object({
  type: z.literal('ball'),
  seq: z.number().int().min(1),
  ball: ballSchema,
});
export type WsBallEvent = z.infer<typeof wsBallEventSchema>;

export const matchIdSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{1,64}$/, 'Invalid match identifier.');

export const predictionBucketSchema = z.enum(['0-5', '6-10', '11+']);
export type PredictionBucket = z.infer<typeof predictionBucketSchema>;

export const predictionStatusSchema = z.enum(['OPEN', 'LOCKED', 'SETTLED']);
export type PredictionStatus = z.infer<typeof predictionStatusSchema>;

export const createPredictionRequestSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0).max(49),
  bucket: predictionBucketSchema,
});
export type CreatePredictionRequest = z.infer<typeof createPredictionRequestSchema>;

export const predictionRecordSchema = z.object({
  id: z.string(),
  matchId: z.string(),
  simulationCycle: z.number().int().min(1),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0),
  bucket: predictionBucketSchema,
  status: predictionStatusSchema,
  actualRuns: z.number().int().nonnegative().nullable(),
  pointsAwarded: z.number().int().nonnegative().nullable(),
  createdAt: z.string(),
  lockedAt: z.string().nullable(),
  settledAt: z.string().nullable(),
});
export type PredictionRecord = z.infer<typeof predictionRecordSchema>;

export const createPredictionResponseSchema = z.object({
  prediction: predictionRecordSchema,
});
export type CreatePredictionResponse = z.infer<typeof createPredictionResponseSchema>;

export const myPredictionsResponseSchema = z.object({
  predictions: z.array(predictionRecordSchema),
});
export type MyPredictionsResponse = z.infer<typeof myPredictionsResponseSchema>;

export const bucketCountsSchema = z.object({
  '0-5': z.number().int().nonnegative(),
  '6-10': z.number().int().nonnegative(),
  '11+': z.number().int().nonnegative(),
});
export type BucketCounts = z.infer<typeof bucketCountsSchema>;

export const aiPredictionViewSchema = z.object({
  bucket: predictionBucketSchema,
  reasoning: z.string(),
  predictedAt: z.string(),
  actualRuns: z.number().int().nonnegative().nullable(),
  actualBucket: predictionBucketSchema.nullable(),
});
export type AiPredictionView = z.infer<typeof aiPredictionViewSchema>;

export const crowdPulseResponseSchema = z.object({
  matchId: z.string(),
  simulationCycle: z.number().int().min(1),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0),
  locked: z.boolean(),
  totalPredictions: z.number().int().nonnegative(),
  buckets: bucketCountsSchema.nullable(),
  percentages: bucketCountsSchema.nullable(),
  aiPrediction: aiPredictionViewSchema.nullable(),
});
export type CrowdPulseResponse = z.infer<typeof crowdPulseResponseSchema>;

export const leaderboardEntrySchema = z.object({
  rank: z.number().int().min(1),
  userId: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().optional(),
  favouriteTeam: z.string().optional(),
  totalPoints: z.number().int().nonnegative(),
  correctPredictions: z.number().int().nonnegative(),
  totalPredictions: z.number().int().nonnegative(),
  isCurrentUser: z.boolean().optional(),
});
export type LeaderboardEntry = z.infer<typeof leaderboardEntrySchema>;

export const leaderboardResponseSchema = z.object({
  matchId: z.string(),
  page: z.number().int().min(1),
  limit: z.number().int().min(1),
  totalUsers: z.number().int().nonnegative(),
  entries: z.array(leaderboardEntrySchema),
  currentUserEntry: leaderboardEntrySchema.nullable(),
});
export type LeaderboardResponse = z.infer<typeof leaderboardResponseSchema>;

export const wsPredictionLockedEventSchema = z.object({
  type: z.literal('prediction:locked'),
  matchId: z.string(),
  simulationCycle: z.number().int().min(1),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0),
  lockedCount: z.number().int().nonnegative(),
  crowd: crowdPulseResponseSchema,
});
export type WsPredictionLockedEvent = z.infer<typeof wsPredictionLockedEventSchema>;

export const wsPredictionSettledEventSchema = z.object({
  type: z.literal('prediction:settled'),
  matchId: z.string(),
  simulationCycle: z.number().int().min(1),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0),
  actualRuns: z.number().int().nonnegative(),
  actualBucket: predictionBucketSchema,
  settledCount: z.number().int().nonnegative(),
  aiPrediction: aiPredictionViewSchema.nullable(),
});
export type WsPredictionSettledEvent = z.infer<typeof wsPredictionSettledEventSchema>;

export const wsLeaderboardUpdatedEventSchema = z.object({
  type: z.literal('leaderboard:updated'),
  matchId: z.string(),
  simulationCycle: z.number().int().min(1),
  entries: z.array(leaderboardEntrySchema),
});
export type WsLeaderboardUpdatedEvent = z.infer<typeof wsLeaderboardUpdatedEventSchema>;

export const wsCrowdUpdatedEventSchema = z.object({
  type: z.literal('crowd:updated'),
  crowd: crowdPulseResponseSchema,
});
export type WsCrowdUpdatedEvent = z.infer<typeof wsCrowdUpdatedEventSchema>;

export const levelTitleSchema = z.enum([
  'Rookie',
  'Contender',
  'Specialist',
  'Expert',
  'Champion',
  'Legend',
]);
export type LevelTitle = z.infer<typeof levelTitleSchema>;

export const XP_LEVEL_THRESHOLDS: ReadonlyArray<{
  level: number;
  title: LevelTitle;
  minXp: number;
}> = [
  { level: 1, title: 'Rookie', minXp: 0 },
  { level: 2, title: 'Contender', minXp: 50 },
  { level: 3, title: 'Specialist', minXp: 150 },
  { level: 4, title: 'Expert', minXp: 350 },
  { level: 5, title: 'Champion', minXp: 700 },
  { level: 6, title: 'Legend', minXp: 1200 },
];

export const xpProgressSchema = z.object({
  xp: z.number().int().nonnegative(),
  level: z.number().int().min(1),
  title: levelTitleSchema,
  currentLevelMinXp: z.number().int().nonnegative(),
  nextLevelMinXp: z.number().int().nonnegative().nullable(),
  xpToNextLevel: z.number().int().nonnegative(),
  progressPercent: z.number().min(0).max(100),
});
export type XpProgress = z.infer<typeof xpProgressSchema>;

export const xpTransactionReasonSchema = z.enum([
  'prediction_submitted',
  'prediction_exact',
  'prediction_adjacent',
  'daily_login',
  'rivalry_challenge',
]);
export type XpTransactionReason = z.infer<typeof xpTransactionReasonSchema>;

export const xpTransactionSchema = z.object({
  id: z.string(),
  reason: xpTransactionReasonSchema,
  amount: z.number().int().positive(),
  referenceId: z.string(),
  createdAt: z.string(),
});
export type XpTransactionView = z.infer<typeof xpTransactionSchema>;

export const fanDnaIdentitySchema = z.enum([
  'Rookie',
  'Oracle',
  'Risk Taker',
  'Specialist',
  'Clutch King',
]);
export type FanDnaIdentity = z.infer<typeof fanDnaIdentitySchema>;

export const fanDnaSchema = z.object({
  identity: fanDnaIdentitySchema,
  explanation: z.string(),
  totalPredictions: z.number().int().nonnegative(),
  settledPredictions: z.number().int().nonnegative(),
  exactPredictions: z.number().int().nonnegative(),
  adjacentPredictions: z.number().int().nonnegative(),
  accuracyPercent: z.number().min(0).max(100),
  exactRatePercent: z.number().min(0).max(100),
  highRiskRatePercent: z.number().min(0).max(100),
  clutchAccuracyPercent: z.number().min(0).max(100),
  currentStreak: z.number().int().nonnegative(),
  bestStreak: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export type FanDnaView = z.infer<typeof fanDnaSchema>;

export const achievementCodeSchema = z.enum([
  'FIRST_PREDICTION',
  'PERFECT_CALL',
  'FIVE_PREDICTIONS',
  'PREDICTION_STREAK',
  'OVER_SPECIALIST',
  'RIVALRY_WINNER',
  'COMEBACK_KING',
]);
export type AchievementCode = z.infer<typeof achievementCodeSchema>;

export const achievementItemSchema = z.object({
  code: achievementCodeSchema,
  name: z.string(),
  description: z.string(),
  unlocked: z.boolean(),
  unlockedAt: z.string().nullable(),
});
export type AchievementItem = z.infer<typeof achievementItemSchema>;

export const progressionResponseSchema = z.object({
  progression: xpProgressSchema,
  recentTransactions: z.array(xpTransactionSchema),
  fanDna: fanDnaSchema,
  achievements: z.array(achievementItemSchema),
  predictionHistory: z.array(predictionRecordSchema),
});
export type ProgressionResponse = z.infer<typeof progressionResponseSchema>;

export const createRoomRequestSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, 'Room name must be at least 3 characters.')
    .max(40, 'Room name must be 40 characters or fewer.'),
  matchId: matchIdSchema.default('demo'),
});
export type CreateRoomRequest = z.infer<typeof createRoomRequestSchema>;

export const joinRoomRequestSchema = z.object({
  inviteCode: z
    .string()
    .trim()
    .min(4, 'Enter a valid invite code.')
    .max(16, 'Invite code is too long.')
    .transform((value) => value.toUpperCase()),
});
export type JoinRoomRequest = z.infer<typeof joinRoomRequestSchema>;

export const roomChampionSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  totalPoints: z.number().int().nonnegative(),
});
export type RoomChampion = z.infer<typeof roomChampionSchema>;

export const roomSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  matchId: z.string(),
  inviteCode: z.string(),
  ownerId: z.string(),
  memberCount: z.number().int().min(0),
  champion: roomChampionSchema.nullable(),
  isOwner: z.boolean(),
  joinedAt: z.string(),
  createdAt: z.string(),
});
export type RoomSummary = z.infer<typeof roomSummarySchema>;

export const roomMemberSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().optional(),
  role: z.enum(['owner', 'member']),
  joinedAt: z.string(),
});
export type RoomMemberView = z.infer<typeof roomMemberSchema>;

export const roomLeaderboardEntrySchema = z.object({
  rank: z.number().int().min(1),
  userId: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().optional(),
  totalPoints: z.number().int().nonnegative(),
  correctPredictions: z.number().int().nonnegative(),
  totalPredictions: z.number().int().nonnegative(),
  isCurrentUser: z.boolean().optional(),
});
export type RoomLeaderboardEntry = z.infer<typeof roomLeaderboardEntrySchema>;

export const roomListResponseSchema = z.object({
  rooms: z.array(roomSummarySchema),
});
export type RoomListResponse = z.infer<typeof roomListResponseSchema>;

export const roomDetailResponseSchema = z.object({
  room: roomSummarySchema,
  members: z.array(roomMemberSchema),
  leaderboard: z.array(roomLeaderboardEntrySchema),
});
export type RoomDetailResponse = z.infer<typeof roomDetailResponseSchema>;

export const roomLeaderboardResponseSchema = z.object({
  roomId: z.string(),
  matchId: z.string(),
  champion: roomChampionSchema.nullable(),
  entries: z.array(roomLeaderboardEntrySchema),
});
export type RoomLeaderboardResponse = z.infer<typeof roomLeaderboardResponseSchema>;

export const wsXpUpdatedEventSchema = z.object({
  type: z.literal('xp:updated'),
  userId: z.string(),
  xp: z.number().int().nonnegative(),
  level: z.number().int().min(1),
  title: levelTitleSchema,
  delta: z.number().int().positive(),
  reason: xpTransactionReasonSchema,
  progress: xpProgressSchema,
});
export type WsXpUpdatedEvent = z.infer<typeof wsXpUpdatedEventSchema>;

export const wsLevelUpEventSchema = z.object({
  type: z.literal('level:up'),
  userId: z.string(),
  previousLevel: z.number().int().min(1),
  newLevel: z.number().int().min(2),
  title: levelTitleSchema,
  xp: z.number().int().nonnegative(),
});
export type WsLevelUpEvent = z.infer<typeof wsLevelUpEventSchema>;

export const wsAchievementUnlockedEventSchema = z.object({
  type: z.literal('achievement:unlocked'),
  userId: z.string(),
  achievement: achievementItemSchema,
});
export type WsAchievementUnlockedEvent = z.infer<typeof wsAchievementUnlockedEventSchema>;

export const wsFanDnaUpdatedEventSchema = z.object({
  type: z.literal('fan-dna:updated'),
  userId: z.string(),
  fanDna: fanDnaSchema,
});
export type WsFanDnaUpdatedEvent = z.infer<typeof wsFanDnaUpdatedEventSchema>;

export const wsRoomMemberJoinedEventSchema = z.object({
  type: z.literal('room:member-joined'),
  roomId: z.string(),
  member: roomMemberSchema,
  memberCount: z.number().int().min(1),
});
export type WsRoomMemberJoinedEvent = z.infer<typeof wsRoomMemberJoinedEventSchema>;

export const wsRoomLeaderboardUpdatedEventSchema = z.object({
  type: z.literal('room:leaderboard-updated'),
  roomId: z.string(),
  matchId: z.string(),
  champion: roomChampionSchema.nullable(),
  entries: z.array(roomLeaderboardEntrySchema),
});
export type WsRoomLeaderboardUpdatedEvent = z.infer<typeof wsRoomLeaderboardUpdatedEventSchema>;

export const ballCommentarySchema = z.object({
  id: z.string(),
  matchId: z.string(),
  seq: z.number().int().min(1),
  simulationCycle: z.number().int().min(1),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().nonnegative(),
  ball: z.number().int().min(1),
  commentary: z.string(),
  source: z.enum(['groq', 'fallback']),
  createdAt: z.string(),
});
export type BallCommentaryView = z.infer<typeof ballCommentarySchema>;

export const commentaryListResponseSchema = z.object({
  commentary: z.array(ballCommentarySchema),
});
export type CommentaryListResponse = z.infer<typeof commentaryListResponseSchema>;

export const askMatchRequestSchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, 'Enter a question of at least 3 characters.')
    .max(200, 'Question must be 200 characters or fewer.'),
});
export type AskMatchRequest = z.infer<typeof askMatchRequestSchema>;

export const askMatchResponseSchema = z.object({
  answer: z.string(),
  grounded: z.boolean(),
  source: z.enum(['groq', 'deterministic']),
});
export type AskMatchResponse = z.infer<typeof askMatchResponseSchema>;

export const chatMessageRequestSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Enter a message.')
    .max(280, 'Message must be 280 characters or fewer.'),
  clientRequestId: z.string().trim().min(1).max(64).optional(),
});
export type ChatMessageRequest = z.infer<typeof chatMessageRequestSchema>;

export const chatMessageViewSchema = z.object({
  id: z.string(),
  matchId: z.string(),
  userId: z.string(),
  userName: z.string(),
  initials: z.string(),
  text: z.string(),
  likes: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type ChatMessageView = z.infer<typeof chatMessageViewSchema>;

export const chatListResponseSchema = z.object({
  messages: z.array(chatMessageViewSchema),
});
export type ChatListResponse = z.infer<typeof chatListResponseSchema>;

export const chatPostResponseSchema = z.object({
  message: chatMessageViewSchema,
});
export type ChatPostResponse = z.infer<typeof chatPostResponseSchema>;

export const wsCommentaryGeneratedEventSchema = z.object({
  type: z.literal('commentary:generated'),
  matchId: z.string(),
  seq: z.number().int().min(1),
  commentary: z.string(),
  source: z.enum(['groq', 'fallback']),
});
export type WsCommentaryGeneratedEvent = z.infer<typeof wsCommentaryGeneratedEventSchema>;

export const wsChatMessageEventSchema = z.object({
  type: z.literal('chat:message'),
  matchId: z.string(),
  message: chatMessageViewSchema,
});
export type WsChatMessageEvent = z.infer<typeof wsChatMessageEventSchema>;

export const wsChatBlockedEventSchema = z.object({
  type: z.literal('chat:blocked'),
  matchId: z.string(),
  reason: z.string(),
});
export type WsChatBlockedEvent = z.infer<typeof wsChatBlockedEventSchema>;

export const wsServerEventSchema = z.discriminatedUnion('type', [
  wsBallEventSchema,
  wsPredictionLockedEventSchema,
  wsPredictionSettledEventSchema,
  wsLeaderboardUpdatedEventSchema,
  wsCrowdUpdatedEventSchema,
  wsXpUpdatedEventSchema,
  wsLevelUpEventSchema,
  wsAchievementUnlockedEventSchema,
  wsFanDnaUpdatedEventSchema,
  wsRoomMemberJoinedEventSchema,
  wsRoomLeaderboardUpdatedEventSchema,
  wsCommentaryGeneratedEventSchema,
  wsChatMessageEventSchema,
  wsChatBlockedEventSchema,
]);
export type WsServerEvent = z.infer<typeof wsServerEventSchema>;

export const adminSimulationLifecycleSchema = z.enum(['STOPPED', 'RUNNING', 'PAUSED']);
export type AdminSimulationLifecycle = z.infer<typeof adminSimulationLifecycleSchema>;

export const adminSimulationEventSchema = z.object({
  id: z.string(),
  type: z.enum(['start', 'pause', 'resume', 'step', 'db_pause', 'db_resume', 'stop']),
  matchId: z.string(),
  seq: z.number().int().nonnegative().nullable(),
  detail: z.string(),
  timestamp: z.string(),
});
export type AdminSimulationEvent = z.infer<typeof adminSimulationEventSchema>;

export const redisStateSchema = z.enum([
  'disabled',
  'connecting',
  'connected',
  'unavailable',
]);
export type RedisState = z.infer<typeof redisStateSchema>;

export const readyResponseSchema = z.object({
  database: z.enum(['connected', 'unavailable']),
  redis: redisStateSchema,
  redisLatencyMs: z.number().nonnegative().nullable(),
  pubsub: z.enum(['disabled', 'active', 'inactive']),
});
export type ReadyResponse = z.infer<typeof readyResponseSchema>;

export const simulatorLeadershipStateSchema = z.enum([
  'SINGLE_INSTANCE',
  'LEADER',
  'FOLLOWER',
  'PAUSED_REDIS_UNAVAILABLE',
  'STOPPED',
]);
export type SimulatorLeadershipState = z.infer<typeof simulatorLeadershipStateSchema>;

export const leadershipTransitionSchema = z.object({
  id: z.string(),
  from: simulatorLeadershipStateSchema,
  to: simulatorLeadershipStateSchema,
  fencingToken: z.number().int().nonnegative().nullable(),
  reason: z.string(),
  timestamp: z.string(),
});
export type LeadershipTransition = z.infer<typeof leadershipTransitionSchema>;

export const adminMatchStatusSchema = z.object({
  matchId: z.string(),
  title: z.string(),
  matchStatus: matchStatusSchema,
  currentInnings: z.union([z.literal(1), z.literal(2)]),
  runs: z.number().int().nonnegative(),
  wickets: z.number().int().min(0).max(10),
  overs: z.string(),
  runRate: z.number().nonnegative(),
  target: z.number().int().positive().nullable(),
  simulationCycle: z.number().int().min(1),
  lastSeq: z.number().int().nonnegative(),
  simulatorState: adminSimulationLifecycleSchema,
  internalSimulatorState: z.string(),
  intervalMs: z.number().int().nonnegative(),
  inFlight: z.boolean(),
  mongoConnected: z.boolean(),
  mongoState: z.string(),
  redisState: redisStateSchema.optional(),
  redisPubSubState: z.enum(['disabled', 'active', 'inactive']).optional(),
  instanceId: z.string().optional(),
  leadershipState: simulatorLeadershipStateSchema.optional(),
  leaseOwner: z.string().nullable().optional(),
  fencingToken: z.number().int().nonnegative().nullable().optional(),
  leaseExpiresAt: z.string().nullable().optional(),
  lastLeaseRenewalAt: z.string().nullable().optional(),
  canSimulateLocally: z.boolean().optional(),
  lastFailureReason: z.string().nullable().optional(),
  leadershipHistory: z.array(leadershipTransitionSchema).optional(),
  wsSubscribers: z.number().int().nonnegative(),
  aiCircuitState: z.enum(['CLOSED', 'OPEN', 'HALF_OPEN']),
  aiCircuitReason: z.string().nullable(),
  aiCircuitCooldownRemainingMs: z.number().int().nonnegative(),
  recentEvents: z.array(adminSimulationEventSchema),
});
export type AdminMatchStatus = z.infer<typeof adminMatchStatusSchema>;

export const adminSimulationControlResponseSchema = z.object({
  action: z.enum(['start', 'pause', 'resume']),
  changed: z.boolean(),
  status: adminMatchStatusSchema,
});
export type AdminSimulationControlResponse = z.infer<
  typeof adminSimulationControlResponseSchema
>;

export const adminSimulateStepResponseSchema = z.object({
  match: matchDetailSchema,
  ball: ballSchema.nullable(),
  simulatorState: adminSimulationLifecycleSchema,
  simulated: z.boolean(),
});
export type AdminSimulateStepResponse = z.infer<typeof adminSimulateStepResponseSchema>;
