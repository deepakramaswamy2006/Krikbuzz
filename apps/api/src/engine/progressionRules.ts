import {
  XP_LEVEL_THRESHOLDS,
  type AchievementCode,
  type FanDnaIdentity,
  type FanDnaView,
  type XpProgress,
  type XpTransactionReason,
} from '@krikbuzz/shared';
import type { PredictionFields } from '../models/Prediction.js';

export const XP_AMOUNTS: Record<XpTransactionReason, number> = {
  prediction_submitted: 5,
  prediction_exact: 20,
  prediction_adjacent: 8,
  daily_login: 5,
  rivalry_challenge: 15,
};

export const MIN_FAN_DNA_SAMPLES = 3;

export interface AchievementDefinition {
  code: AchievementCode;
  name: string;
  description: string;
}

export const ACHIEVEMENT_DEFINITIONS: readonly AchievementDefinition[] = [
  {
    code: 'FIRST_PREDICTION',
    name: 'First Prediction',
    description: 'Submit your first over prediction.',
  },
  {
    code: 'PERFECT_CALL',
    name: 'Perfect Call',
    description: 'Nail an exact run-bucket prediction (+10 pts).',
  },
  {
    code: 'FIVE_PREDICTIONS',
    name: 'Five Predictions',
    description: 'Submit at least five over predictions.',
  },
  {
    code: 'PREDICTION_STREAK',
    name: 'Prediction Streak',
    description: 'Score points on 3 consecutive settled predictions.',
  },
  {
    code: 'OVER_SPECIALIST',
    name: 'Over Specialist',
    description: 'Achieve 3 exact over predictions.',
  },
  {
    code: 'RIVALRY_WINNER',
    name: 'Rivalry Winner',
    description: 'Lead a Rivalry Room standings table with 10+ points.',
  },
  {
    code: 'COMEBACK_KING',
    name: 'Comeback King',
    description: 'Hit an exact prediction in innings 2 after missing an earlier call.',
  },
];

export function calculateLevelProgress(xp: number): XpProgress {
  const safeXp = Math.max(0, Math.floor(xp));
  let current = XP_LEVEL_THRESHOLDS[0];
  let next: (typeof XP_LEVEL_THRESHOLDS)[number] | null = null;

  for (let i = 0; i < XP_LEVEL_THRESHOLDS.length; i++) {
    if (safeXp >= XP_LEVEL_THRESHOLDS[i].minXp) {
      current = XP_LEVEL_THRESHOLDS[i];
      next = XP_LEVEL_THRESHOLDS[i + 1] ?? null;
    }
  }

  if (!next) {
    return {
      xp: safeXp,
      level: current.level,
      title: current.title,
      currentLevelMinXp: current.minXp,
      nextLevelMinXp: null,
      xpToNextLevel: 0,
      progressPercent: 100,
    };
  }

  const span = Math.max(1, next.minXp - current.minXp);
  const earnedInLevel = safeXp - current.minXp;
  const progressPercent = Math.min(100, Math.max(0, Math.round((earnedInLevel / span) * 100)));

  return {
    xp: safeXp,
    level: current.level,
    title: current.title,
    currentLevelMinXp: current.minXp,
    nextLevelMinXp: next.minXp,
    xpToNextLevel: Math.max(0, next.minXp - safeXp),
    progressPercent,
  };
}

export function classifyFanDna(
  predictions: readonly Pick<
    PredictionFields,
    'bucket' | 'status' | 'pointsAwarded' | 'innings' | 'over' | 'createdAt'
  >[],
  now = new Date(),
): Omit<FanDnaView, 'updatedAt'> & { updatedAt: string } {
  const totalPredictions = predictions.length;
  const settled = predictions.filter((p) => p.status === 'SETTLED');
  const settledPredictions = settled.length;

  const exactPredictions = settled.filter((p) => p.pointsAwarded === 10).length;
  const adjacentPredictions = settled.filter((p) => p.pointsAwarded === 3).length;
  const scoringPredictions = exactPredictions + adjacentPredictions;

  const accuracyPercent =
    settledPredictions > 0 ? Math.round((scoringPredictions / settledPredictions) * 100) : 0;
  const exactRatePercent =
    settledPredictions > 0 ? Math.round((exactPredictions / settledPredictions) * 100) : 0;
  const highRiskCount = predictions.filter((p) => p.bucket === '11+').length;
  const highRiskRatePercent =
    totalPredictions > 0 ? Math.round((highRiskCount / totalPredictions) * 100) : 0;

  const clutchSettled = settled.filter((p) => p.innings === 2 || p.over >= 14);
  const clutchCorrect = clutchSettled.filter((p) => (p.pointsAwarded ?? 0) > 0).length;
  const clutchAccuracyPercent =
    clutchSettled.length > 0 ? Math.round((clutchCorrect / clutchSettled.length) * 100) : 0;

  let currentStreak = 0;
  let bestStreak = 0;
  for (const pred of settled) {
    if ((pred.pointsAwarded ?? 0) > 0) {
      currentStreak += 1;
      bestStreak = Math.max(bestStreak, currentStreak);
    } else {
      currentStreak = 0;
    }
  }

  let identity: FanDnaIdentity = 'Rookie';
  let explanation = `Complete at least ${MIN_FAN_DNA_SAMPLES} settled predictions (${settledPredictions}/${MIN_FAN_DNA_SAMPLES}) to unlock your Fan DNA identity.`;

  if (settledPredictions >= MIN_FAN_DNA_SAMPLES) {
    if (exactRatePercent >= 50) {
      identity = 'Oracle';
      explanation = `Pinpoint reader: ${exactRatePercent}% exact over calls across ${settledPredictions} settled overs.`;
    } else if (clutchSettled.length >= 2 && clutchAccuracyPercent >= 65) {
      identity = 'Clutch King';
      explanation = `Thrives under pressure with ${clutchAccuracyPercent}% accuracy across second-innings and death overs.`;
    } else if (highRiskRatePercent >= 45) {
      identity = 'Risk Taker';
      explanation = `Aggressive caller: ${highRiskRatePercent}% of predictions target high-scoring 11+ run overs.`;
    } else if (accuracyPercent >= 60) {
      identity = 'Specialist';
      explanation = `Consistent over reader holding ${accuracyPercent}% scoring accuracy across ${settledPredictions} settled overs.`;
    } else {
      identity = highRiskRatePercent >= 30 ? 'Risk Taker' : 'Specialist';
      explanation = `Developing tactical profile with ${accuracyPercent}% scoring accuracy across ${settledPredictions} settled overs.`;
    }
  }

  return {
    identity,
    explanation,
    totalPredictions,
    settledPredictions,
    exactPredictions,
    adjacentPredictions,
    accuracyPercent,
    exactRatePercent,
    highRiskRatePercent,
    clutchAccuracyPercent,
    currentStreak,
    bestStreak,
    updatedAt: now.toISOString(),
  };
}

export function evaluateEarnedAchievements(params: {
  totalPredictions: number;
  exactPredictions: number;
  bestStreak: number;
  settledPredictions: readonly Pick<
    PredictionFields,
    'innings' | 'pointsAwarded' | 'status'
  >[];
  hasRivalryWin?: boolean;
}): AchievementCode[] {
  const earned: AchievementCode[] = [];
  if (params.totalPredictions >= 1) earned.push('FIRST_PREDICTION');
  if (params.exactPredictions >= 1) earned.push('PERFECT_CALL');
  if (params.totalPredictions >= 5) earned.push('FIVE_PREDICTIONS');
  if (params.bestStreak >= 3) earned.push('PREDICTION_STREAK');
  if (params.exactPredictions >= 3) earned.push('OVER_SPECIALIST');
  if (params.hasRivalryWin) earned.push('RIVALRY_WINNER');

  // Comeback King: scored an exact 10-pt call in innings 2 after at least one 0-pt miss
  const settled = params.settledPredictions.filter((p) => p.status === 'SETTLED');
  let sawMiss = false;
  let achievedComeback = false;
  for (const pred of settled) {
    if (pred.pointsAwarded === 0) sawMiss = true;
    if (sawMiss && pred.innings === 2 && pred.pointsAwarded === 10) {
      achievedComeback = true;
      break;
    }
  }
  if (achievedComeback) earned.push('COMEBACK_KING');

  return earned;
}
