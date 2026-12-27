import mongoose from 'mongoose';
import type {
  AiPredictionView,
  BucketCounts,
  CrowdPulseResponse,
  LeaderboardEntry,
  LeaderboardResponse,
  PredictionBucket,
  PredictionRecord,
} from '@krikbuzz/shared';
import { calculateOverRuns, scorePrediction } from '../engine/predictionScoring.js';
import {
  AiOverPredictionModel,
  serializeAiPrediction,
  type AiOverPredictionFields,
} from '../models/AiOverPrediction.js';
import { BallModel, type BallFields } from '../models/Ball.js';
import { MatchModel, type MatchFields } from '../models/Match.js';
import { OverPredictionStateModel } from '../models/OverPredictionState.js';
import {
  PredictionModel,
  serializePrediction,
  type PredictionFields,
} from '../models/Prediction.js';
import { isDuplicateKeyError, UserModel } from '../models/User.js';
import { UserMatchStatsModel, type UserMatchStatsFields } from '../models/UserMatchStats.js';
import { ensureAiOverPrediction } from './aiPrediction.js';
import {
  awardXpIdempotent,
  recalculateUserProgression,
} from './progression.js';
import { processRivalryRoomsAfterSettlement } from './rooms.js';

export class PredictionHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'PredictionHttpError';
    this.status = status;
  }
}

export async function hasOverStarted(
  match: Pick<
    MatchFields,
    'matchId' | 'simulationCycle' | 'currentInnings' | 'status' | 'legalBalls' | 'maxOvers'
  >,
  innings: 1 | 2,
  over: number,
): Promise<boolean> {
  if (match.status === 'COMPLETE') return true;
  if (innings < match.currentInnings) return true;
  if (innings === 1 && match.status === 'INNINGS_BREAK') return true;

  if (innings === match.currentInnings) {
    const currentOver = Math.floor(match.legalBalls / 6);
    if (over < currentOver) return true;

    const firstBallExists = await BallModel.exists({
      matchId: match.matchId,
      simulationCycle: match.simulationCycle,
      innings,
      over,
    });
    if (firstBallExists) return true;

    const lockedStateExists = await OverPredictionStateModel.exists({
      matchId: match.matchId,
      simulationCycle: match.simulationCycle,
      innings,
      over,
      status: { $in: ['LOCKED', 'SETTLED'] },
    });
    if (lockedStateExists) return true;
  }

  return false;
}

function emptyCounts(): BucketCounts {
  return { '0-5': 0, '6-10': 0, '11+': 0 };
}

function computeBucketPercentages(counts: BucketCounts, total: number): BucketCounts {
  if (total <= 0) return emptyCounts();
  return {
    '0-5': Math.round((counts['0-5'] / total) * 100),
    '6-10': Math.round((counts['6-10'] / total) * 100),
    '11+': Math.round((counts['11+'] / total) * 100),
  };
}

export async function buildCrowdPulse(params: {
  match: MatchFields;
  innings: 1 | 2;
  over: number;
  forceLocked?: boolean;
}): Promise<CrowdPulseResponse> {
  const { match, innings, over } = params;
  const locked =
    params.forceLocked ?? (await hasOverStarted(match, innings, over));

  const docs = await PredictionModel.find({
    matchId: match.matchId,
    simulationCycle: match.simulationCycle,
    innings,
    over,
  })
    .select('bucket')
    .lean<Pick<PredictionFields, 'bucket'>[]>();

  const totalPredictions = docs.length;

  // Strictly hide crowd distribution and AI prediction until the over locks.
  if (!locked) {
    return {
      matchId: match.matchId,
      simulationCycle: match.simulationCycle,
      innings,
      over,
      locked: false,
      totalPredictions,
      buckets: null,
      percentages: null,
      aiPrediction: null,
    };
  }

  const buckets = emptyCounts();
  for (const doc of docs) {
    buckets[doc.bucket] += 1;
  }
  const percentages = computeBucketPercentages(buckets, totalPredictions);

  const aiDoc = await AiOverPredictionModel.findOne({
    matchId: match.matchId,
    simulationCycle: match.simulationCycle,
    innings,
    over,
  }).lean<AiOverPredictionFields | null>();

  return {
    matchId: match.matchId,
    simulationCycle: match.simulationCycle,
    innings,
    over,
    locked: true,
    totalPredictions,
    buckets,
    percentages,
    aiPrediction: aiDoc ? serializeAiPrediction(aiDoc) : null,
  };
}

export async function submitUserPrediction(params: {
  matchId: string;
  userId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
}): Promise<{ prediction: PredictionRecord; crowd: CrowdPulseResponse }> {
  const match = await MatchModel.findOne({ matchId: params.matchId }).lean<MatchFields | null>();
  if (!match) {
    throw new PredictionHttpError(404, 'Match not found');
  }

  if (params.over < 0 || params.over >= match.maxOvers) {
    throw new PredictionHttpError(
      400,
      `Over must be between 0 and ${match.maxOvers - 1} for this match.`,
    );
  }

  const started = await hasOverStarted(match, params.innings, params.over);
  if (started) {
    throw new PredictionHttpError(409, 'Predictions for this over are already locked.');
  }

  const userObjectId = new mongoose.Types.ObjectId(params.userId);
  const existing = await PredictionModel.findOne({
    matchId: params.matchId,
    simulationCycle: match.simulationCycle,
    userId: userObjectId,
    innings: params.innings,
    over: params.over,
  })
    .select('_id')
    .lean();

  if (existing) {
    throw new PredictionHttpError(
      409,
      'You have already submitted a prediction for this over.',
    );
  }

  // Ensure AI statistical baseline exists before the over begins.
  await ensureAiOverPrediction({
    matchId: params.matchId,
    simulationCycle: match.simulationCycle,
    innings: params.innings,
    over: params.over,
    maxOvers: match.maxOvers,
    currentWickets: params.innings === match.currentInnings ? match.wickets : 0,
  });

  let created: PredictionFields & { _id: unknown };
  try {
    const doc = await PredictionModel.create({
      matchId: params.matchId,
      simulationCycle: match.simulationCycle,
      userId: userObjectId,
      innings: params.innings,
      over: params.over,
      bucket: params.bucket,
      status: 'OPEN',
    });
    created = doc.toObject() as PredictionFields & { _id: unknown };
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new PredictionHttpError(
        409,
        'You have already submitted a prediction for this over.',
      );
    }
    throw error;
  }

  await UserMatchStatsModel.findOneAndUpdate(
    { matchId: params.matchId, userId: userObjectId },
    {
      $inc: { totalPredictions: 1 },
      $setOnInsert: {
        totalPoints: 0,
        correctPredictions: 0,
        settledPredictions: 0,
      },
    },
    { upsert: true },
  );

  await awardXpIdempotent({
    userId: params.userId,
    reason: 'prediction_submitted',
    referenceId: `pred_submit:${String(created._id)}`,
  });
  await recalculateUserProgression(params.userId);

  const crowd = await buildCrowdPulse({
    match,
    innings: params.innings,
    over: params.over,
    forceLocked: false,
  });

  return {
    prediction: serializePrediction(created),
    crowd,
  };
}

export async function getUserMatchPredictions(params: {
  matchId: string;
  userId: string;
  cycle?: number;
}): Promise<PredictionRecord[]> {
  const match = await MatchModel.findOne({ matchId: params.matchId }).lean<MatchFields | null>();
  if (!match) {
    throw new PredictionHttpError(404, 'Match not found');
  }

  const targetCycle = params.cycle ?? match.simulationCycle;
  const docs = await PredictionModel.find({
    matchId: params.matchId,
    simulationCycle: targetCycle,
    userId: new mongoose.Types.ObjectId(params.userId),
  })
    .sort({ innings: 1, over: 1 })
    .lean<(PredictionFields & { _id: unknown })[]>();

  return docs.map(serializePrediction);
}

export async function getMatchCrowdPulse(params: {
  matchId: string;
  innings?: 1 | 2;
  over?: number;
}): Promise<CrowdPulseResponse> {
  const match = await MatchModel.findOne({ matchId: params.matchId }).lean<MatchFields | null>();
  if (!match) {
    throw new PredictionHttpError(404, 'Match not found');
  }

  const targetInnings = params.innings ?? match.currentInnings;
  const defaultOver = Math.min(match.maxOvers - 1, Math.floor(match.legalBalls / 6));
  const targetOver = params.over ?? defaultOver;

  if (targetOver < 0 || targetOver >= match.maxOvers) {
    throw new PredictionHttpError(
      400,
      `Over must be between 0 and ${match.maxOvers - 1} for this match.`,
    );
  }

  return buildCrowdPulse({
    match,
    innings: targetInnings,
    over: targetOver,
  });
}

export async function getMatchLeaderboard(params: {
  matchId: string;
  page: number;
  limit: number;
  currentUserId?: string;
}): Promise<LeaderboardResponse> {
  const exists = await MatchModel.exists({ matchId: params.matchId });
  if (!exists) {
    throw new PredictionHttpError(404, 'Match not found');
  }

  const totalUsers = await UserMatchStatsModel.countDocuments({ matchId: params.matchId });
  const skip = (params.page - 1) * params.limit;

  const statsDocs = await UserMatchStatsModel.find({ matchId: params.matchId })
    .sort({ totalPoints: -1, correctPredictions: -1, totalPredictions: -1, userId: 1 })
    .skip(skip)
    .limit(params.limit)
    .lean<UserMatchStatsFields[]>();

  const userIds = statsDocs.map((s) => s.userId);
  const currentObjectId =
    params.currentUserId && mongoose.Types.ObjectId.isValid(params.currentUserId)
      ? new mongoose.Types.ObjectId(params.currentUserId)
      : null;

  if (
    currentObjectId &&
    !userIds.some((id) => String(id) === String(currentObjectId))
  ) {
    userIds.push(currentObjectId);
  }

  const users = await UserModel.find({ _id: { $in: userIds } })
    .select('name avatarUrl favouriteTeam')
    .lean<
      Array<{
        _id: unknown;
        name: string;
        avatarUrl?: string;
        favouriteTeam?: string;
      }>
    >();

  const userMap = new Map(users.map((u) => [String(u._id), u]));

  const entries: LeaderboardEntry[] = statsDocs.map((stat, idx) => {
    const uid = String(stat.userId);
    const user = userMap.get(uid);
    return {
      rank: skip + idx + 1,
      userId: uid,
      displayName: user?.name ?? 'Fan',
      ...(user?.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
      ...(user?.favouriteTeam ? { favouriteTeam: user.favouriteTeam } : {}),
      totalPoints: stat.totalPoints,
      correctPredictions: stat.correctPredictions,
      totalPredictions: stat.totalPredictions,
      isCurrentUser: currentObjectId ? uid === String(currentObjectId) : false,
    };
  });

  let currentUserEntry: LeaderboardEntry | null =
    entries.find((e) => e.isCurrentUser) ?? null;

  if (!currentUserEntry && currentObjectId) {
    const ownStat = await UserMatchStatsModel.findOne({
      matchId: params.matchId,
      userId: currentObjectId,
    }).lean<UserMatchStatsFields | null>();

    if (ownStat) {
      const higherCount = await UserMatchStatsModel.countDocuments({
        matchId: params.matchId,
        $or: [
          { totalPoints: { $gt: ownStat.totalPoints } },
          {
            totalPoints: ownStat.totalPoints,
            correctPredictions: { $gt: ownStat.correctPredictions },
          },
          {
            totalPoints: ownStat.totalPoints,
            correctPredictions: ownStat.correctPredictions,
            totalPredictions: { $gt: ownStat.totalPredictions },
          },
          {
            totalPoints: ownStat.totalPoints,
            correctPredictions: ownStat.correctPredictions,
            totalPredictions: ownStat.totalPredictions,
            userId: { $lt: currentObjectId },
          },
        ],
      });
      const user = userMap.get(String(currentObjectId));
      currentUserEntry = {
        rank: higherCount + 1,
        userId: String(currentObjectId),
        displayName: user?.name ?? 'Fan',
        ...(user?.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
        ...(user?.favouriteTeam ? { favouriteTeam: user.favouriteTeam } : {}),
        totalPoints: ownStat.totalPoints,
        correctPredictions: ownStat.correctPredictions,
        totalPredictions: ownStat.totalPredictions,
        isCurrentUser: true,
      };
    }
  }

  return {
    matchId: params.matchId,
    page: params.page,
    limit: params.limit,
    totalUsers,
    entries,
    currentUserEntry,
  };
}

export async function lockOverPredictions(params: {
  match: MatchFields;
  innings: 1 | 2;
  over: number;
  wicketsBeforeOver: number;
}): Promise<{
  lockedNow: boolean;
  lockedCount: number;
  crowd: CrowdPulseResponse;
}> {
  const { match, innings, over, wicketsBeforeOver } = params;
  const now = new Date();

  await ensureAiOverPrediction({
    matchId: match.matchId,
    simulationCycle: match.simulationCycle,
    innings,
    over,
    maxOvers: match.maxOvers,
    currentWickets: wicketsBeforeOver,
  });

  const existingState = await OverPredictionStateModel.findOne({
    matchId: match.matchId,
    simulationCycle: match.simulationCycle,
    innings,
    over,
  }).lean();

  if (existingState && (existingState.status === 'LOCKED' || existingState.status === 'SETTLED')) {
    const crowd = await buildCrowdPulse({
      match,
      innings,
      over,
      forceLocked: true,
    });
    return { lockedNow: false, lockedCount: 0, crowd };
  }

  const stateClaim = await OverPredictionStateModel.findOneAndUpdate(
    {
      matchId: match.matchId,
      simulationCycle: match.simulationCycle,
      innings,
      over,
      status: { $nin: ['LOCKED', 'SETTLED'] },
    },
    {
      $set: {
        status: 'LOCKED',
        lockedAt: now,
      },
      $setOnInsert: {
        matchId: match.matchId,
        simulationCycle: match.simulationCycle,
        innings,
        over,
        actualRuns: null,
        actualBucket: null,
        settledAt: null,
        settledCount: 0,
      },
    },
    { upsert: true, returnDocument: 'after' },
  ).lean();

  const updateRes = await PredictionModel.updateMany(
    {
      matchId: match.matchId,
      simulationCycle: match.simulationCycle,
      innings,
      over,
      status: 'OPEN',
    },
    {
      $set: {
        status: 'LOCKED',
        lockedAt: now,
      },
    },
  );

  const crowd = await buildCrowdPulse({
    match,
    innings,
    over,
    forceLocked: true,
  });

  return {
    lockedNow: Boolean(stateClaim),
    lockedCount: updateRes.modifiedCount,
    crowd,
  };
}

export async function settleOverPredictions(params: {
  match: MatchFields;
  innings: 1 | 2;
  over: number;
}): Promise<{
  settledNow: boolean;
  actualRuns: number;
  actualBucket: PredictionBucket;
  settledCount: number;
  aiPrediction: AiPredictionView | null;
  topLeaderboard: LeaderboardEntry[];
}> {
  const { match, innings, over } = params;
  const now = new Date();

  const existingState = await OverPredictionStateModel.findOne({
    matchId: match.matchId,
    simulationCycle: match.simulationCycle,
    innings,
    over,
  }).lean();

  if (existingState?.status === 'SETTLED') {
    const aiDoc = await AiOverPredictionModel.findOne({
      matchId: match.matchId,
      simulationCycle: match.simulationCycle,
      innings,
      over,
    }).lean<AiOverPredictionFields | null>();
    const lb = await getMatchLeaderboard({ matchId: match.matchId, page: 1, limit: 10 });
    return {
      settledNow: false,
      actualRuns: existingState.actualRuns ?? 0,
      actualBucket: existingState.actualBucket ?? '0-5',
      settledCount: 0,
      aiPrediction: aiDoc ? serializeAiPrediction(aiDoc) : null,
      topLeaderboard: lb.entries,
    };
  }

  const overBalls = await BallModel.find({
    matchId: match.matchId,
    simulationCycle: match.simulationCycle,
    innings,
    over,
  })
    .sort({ seq: 1 })
    .select('runs batterRuns extras')
    .lean<Pick<BallFields, 'runs' | 'batterRuns' | 'extras'>[]>();

  const actualRuns = calculateOverRuns(overBalls);
  const sampleScore = scorePrediction('0-5', actualRuns);
  const actualBucket = sampleScore.actualBucket;

  // Atomically claim settlement transition for this over so replay/restart never settles twice.
  const claimed = await OverPredictionStateModel.findOneAndUpdate(
    {
      matchId: match.matchId,
      simulationCycle: match.simulationCycle,
      innings,
      over,
      status: { $ne: 'SETTLED' },
    },
    {
      $set: {
        status: 'SETTLED',
        actualRuns,
        actualBucket,
        settledAt: now,
      },
      $setOnInsert: {
        matchId: match.matchId,
        simulationCycle: match.simulationCycle,
        innings,
        over,
        lockedAt: now,
        settledCount: 0,
      },
    },
    { upsert: true, returnDocument: 'after' },
  ).lean();

  if (!claimed) {
    const lb = await getMatchLeaderboard({ matchId: match.matchId, page: 1, limit: 10 });
    return {
      settledNow: false,
      actualRuns,
      actualBucket,
      settledCount: 0,
      aiPrediction: null,
      topLeaderboard: lb.entries,
    };
  }

  const unsettled = await PredictionModel.find({
    matchId: match.matchId,
    simulationCycle: match.simulationCycle,
    innings,
    over,
    status: { $ne: 'SETTLED' },
  }).lean<(PredictionFields & { _id: unknown })[]>();

  let settledCount = 0;
  const settledUsers = new Map<string, number[]>();
  for (const pred of unsettled) {
    const scored = scorePrediction(pred.bucket, actualRuns);
    const updatedPred = await PredictionModel.findOneAndUpdate(
      { _id: pred._id, status: { $ne: 'SETTLED' } },
      {
        $set: {
          status: 'SETTLED',
          actualRuns,
          pointsAwarded: scored.pointsAwarded,
          lockedAt: pred.lockedAt ?? now,
          settledAt: now,
        },
      },
      { returnDocument: 'after' },
    ).lean();

    if (updatedPred) {
      settledCount += 1;
      const uid = String(pred.userId);
      const list = settledUsers.get(uid) ?? [];
      list.push(scored.pointsAwarded);
      settledUsers.set(uid, list);

      await UserMatchStatsModel.findOneAndUpdate(
        { matchId: match.matchId, userId: pred.userId },
        {
          $inc: {
            totalPoints: scored.pointsAwarded,
            correctPredictions: scored.isExact ? 1 : 0,
            settledPredictions: 1,
          },
          $setOnInsert: { totalPredictions: 1 },
        },
        { upsert: true },
      );

      if (scored.pointsAwarded === 10) {
        await awardXpIdempotent({
          userId: uid,
          reason: 'prediction_exact',
          referenceId: `pred_settle:${String(pred._id)}`,
        });
      } else if (scored.pointsAwarded === 3) {
        await awardXpIdempotent({
          userId: uid,
          reason: 'prediction_adjacent',
          referenceId: `pred_settle:${String(pred._id)}`,
        });
      }
    }
  }

  for (const uid of settledUsers.keys()) {
    await recalculateUserProgression(uid);
  }

  if (settledUsers.size > 0) {
    await processRivalryRoomsAfterSettlement({
      matchId: match.matchId,
      simulationCycle: match.simulationCycle,
      settledUserIds: Array.from(settledUsers.keys()),
    });
  }

  await OverPredictionStateModel.updateOne(
    { _id: claimed._id },
    { $set: { settledCount } },
  );

  // Update AI over prediction outcome
  const existingAi = await AiOverPredictionModel.findOne({
    matchId: match.matchId,
    simulationCycle: match.simulationCycle,
    innings,
    over,
  }).lean<(AiOverPredictionFields & { _id: unknown }) | null>();

  let aiPrediction: AiPredictionView | null = null;
  if (existingAi) {
    const aiScore = scorePrediction(existingAi.bucket, actualRuns);
    const updatedAi = await AiOverPredictionModel.findOneAndUpdate(
      { _id: existingAi._id },
      {
        $set: {
          actualRuns,
          actualBucket,
          pointsAwarded: aiScore.pointsAwarded,
        },
      },
      { returnDocument: 'after' },
    ).lean<AiOverPredictionFields | null>();
    aiPrediction = updatedAi ? serializeAiPrediction(updatedAi) : null;
  }

  const lb = await getMatchLeaderboard({ matchId: match.matchId, page: 1, limit: 10 });

  return {
    settledNow: true,
    actualRuns,
    actualBucket,
    settledCount,
    aiPrediction,
    topLeaderboard: lb.entries,
  };
}
