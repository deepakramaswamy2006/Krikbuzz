import mongoose from 'mongoose';
import type {
  AchievementCode,
  AchievementItem,
  ProgressionResponse,
  XpTransactionReason,
} from '@krikbuzz/shared';
import {
  ACHIEVEMENT_DEFINITIONS,
  XP_AMOUNTS,
  calculateLevelProgress,
  classifyFanDna,
  evaluateEarnedAchievements,
} from '../engine/progressionRules.js';
import {
  PredictionModel,
  serializePrediction,
  type PredictionFields,
} from '../models/Prediction.js';
import { UserModel, isDuplicateKeyError } from '../models/User.js';
import {
  UserAchievementModel,
  type UserAchievementFields,
} from '../models/UserAchievement.js';
import {
  UserProgressionModel,
  serializeFanDna,
  type UserProgressionFields,
} from '../models/UserProgression.js';
import {
  XpTransactionModel,
  serializeXpTransaction,
  type XpTransactionFields,
} from '../models/XpTransaction.js';
import { matchHub } from '../ws/matchHub.js';

export async function awardXpIdempotent(params: {
  userId: string;
  reason: XpTransactionReason;
  referenceId: string;
  amount?: number;
  emitEvents?: boolean;
}): Promise<{ awarded: boolean; xp: number; level: number }> {
  const amount = params.amount ?? XP_AMOUNTS[params.reason];
  const userObjectId = new mongoose.Types.ObjectId(params.userId);

  try {
    await XpTransactionModel.create({
      userId: userObjectId,
      reason: params.reason,
      amount,
      referenceId: params.referenceId,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const current = await UserModel.findById(userObjectId).select('xp level').lean();
      return {
        awarded: false,
        xp: current?.xp ?? 0,
        level: current?.level ?? 1,
      };
    }
    throw error;
  }

  const updated = await UserModel.findOneAndUpdate(
    { _id: userObjectId },
    { $inc: { xp: amount } },
    { returnDocument: 'after' },
  )
    .select('xp level')
    .lean();

  if (!updated) {
    return { awarded: false, xp: 0, level: 1 };
  }

  const prevProgress = calculateLevelProgress(Math.max(0, updated.xp - amount));
  const nextProgress = calculateLevelProgress(updated.xp);

  if (nextProgress.level !== updated.level) {
    await UserModel.updateOne(
      { _id: userObjectId },
      { $set: { level: nextProgress.level } },
    );
  }

  if (params.emitEvents !== false) {
    matchHub.publishUserEvent(params.userId, {
      type: 'xp:updated',
      userId: params.userId,
      xp: nextProgress.xp,
      level: nextProgress.level,
      title: nextProgress.title,
      delta: amount,
      reason: params.reason,
      progress: nextProgress,
    });

    if (nextProgress.level > prevProgress.level) {
      matchHub.publishUserEvent(params.userId, {
        type: 'level:up',
        userId: params.userId,
        previousLevel: prevProgress.level,
        newLevel: nextProgress.level,
        title: nextProgress.title,
        xp: nextProgress.xp,
      });
    }
  }

  return {
    awarded: true,
    xp: nextProgress.xp,
    level: nextProgress.level,
  };
}

export async function awardDailyLoginXp(
  userId: string,
  now = new Date(),
): Promise<{ awarded: boolean; xp: number; level: number }> {
  const dayKey = now.toISOString().slice(0, 10);
  return awardXpIdempotent({
    userId,
    reason: 'daily_login',
    referenceId: `daily_login:${dayKey}`,
  });
}

export async function unlockAchievementIdempotent(
  userId: string,
  code: AchievementCode,
  emitEvent = true,
): Promise<AchievementItem | null> {
  const userObjectId = new mongoose.Types.ObjectId(userId);
  const now = new Date();

  try {
    await UserAchievementModel.create({
      userId: userObjectId,
      code,
      unlockedAt: now,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return null;
    }
    throw error;
  }

  const def = ACHIEVEMENT_DEFINITIONS.find((a) => a.code === code);
  if (!def) return null;

  const item: AchievementItem = {
    code: def.code,
    name: def.name,
    description: def.description,
    unlocked: true,
    unlockedAt: now.toISOString(),
  };

  if (emitEvent) {
    matchHub.publishUserEvent(userId, {
      type: 'achievement:unlocked',
      userId,
      achievement: item,
    });
  }

  return item;
}

export async function recalculateUserProgression(
  userId: string,
  options?: { emitEvents?: boolean; hasRivalryWin?: boolean },
): Promise<void> {
  const userObjectId = new mongoose.Types.ObjectId(userId);
  const predictions = await PredictionModel.find({ userId: userObjectId })
    .sort({ createdAt: 1 })
    .select('bucket status pointsAwarded innings over createdAt')
    .lean<
      Pick<
        PredictionFields,
        'bucket' | 'status' | 'pointsAwarded' | 'innings' | 'over' | 'createdAt'
      >[]
    >();

  const dna = classifyFanDna(predictions);
  const saved = await UserProgressionModel.findOneAndUpdate(
    { userId: userObjectId },
    {
      $set: {
        identity: dna.identity,
        explanation: dna.explanation,
        totalPredictions: dna.totalPredictions,
        settledPredictions: dna.settledPredictions,
        exactPredictions: dna.exactPredictions,
        adjacentPredictions: dna.adjacentPredictions,
        accuracyPercent: dna.accuracyPercent,
        exactRatePercent: dna.exactRatePercent,
        highRiskRatePercent: dna.highRiskRatePercent,
        clutchAccuracyPercent: dna.clutchAccuracyPercent,
        currentStreak: dna.currentStreak,
        bestStreak: dna.bestStreak,
      },
    },
    { upsert: true, returnDocument: 'after' },
  ).lean<UserProgressionFields>();

  if (options?.emitEvents !== false && saved) {
    matchHub.publishUserEvent(userId, {
      type: 'fan-dna:updated',
      userId,
      fanDna: serializeFanDna(saved),
    });
  }

  const earnedCodes = evaluateEarnedAchievements({
    totalPredictions: dna.totalPredictions,
    exactPredictions: dna.exactPredictions,
    bestStreak: dna.bestStreak,
    settledPredictions: predictions,
    hasRivalryWin: options?.hasRivalryWin,
  });

  for (const code of earnedCodes) {
    await unlockAchievementIdempotent(userId, code, options?.emitEvents !== false);
  }
}

export async function getUserProgressionOverview(
  userId: string,
): Promise<ProgressionResponse> {
  const userObjectId = new mongoose.Types.ObjectId(userId);

  const [user, transactions, progressionDoc, unlockedDocs, predictionDocs] =
    await Promise.all([
      UserModel.findById(userObjectId).select('xp level').lean(),
      XpTransactionModel.find({ userId: userObjectId })
        .sort({ createdAt: -1 })
        .limit(15)
        .lean<(XpTransactionFields & { _id: unknown })[]>(),
      UserProgressionModel.findOne({ userId: userObjectId }).lean<UserProgressionFields | null>(),
      UserAchievementModel.find({ userId: userObjectId }).lean<UserAchievementFields[]>(),
      PredictionModel.find({ userId: userObjectId })
        .sort({ createdAt: -1 })
        .limit(20)
        .lean<(PredictionFields & { _id: unknown })[]>(),
    ]);

  let fanDnaDoc = progressionDoc;
  if (!fanDnaDoc) {
    await recalculateUserProgression(userId, { emitEvents: false });
    fanDnaDoc = await UserProgressionModel.findOne({
      userId: userObjectId,
    }).lean<UserProgressionFields | null>();
  }

  const unlockedMap = new Map(
    unlockedDocs.map((a) => [a.code, new Date(a.unlockedAt).toISOString()]),
  );

  const achievements: AchievementItem[] = ACHIEVEMENT_DEFINITIONS.map((def) => {
    const unlockedAt = unlockedMap.get(def.code) ?? null;
    return {
      code: def.code,
      name: def.name,
      description: def.description,
      unlocked: unlockedAt !== null,
      unlockedAt,
    };
  });

  return {
    progression: calculateLevelProgress(user?.xp ?? 0),
    recentTransactions: transactions.map(serializeXpTransaction),
    fanDna: fanDnaDoc
      ? serializeFanDna(fanDnaDoc)
      : classifyFanDna([]),
    achievements,
    predictionHistory: predictionDocs.map(serializePrediction),
  };
}
