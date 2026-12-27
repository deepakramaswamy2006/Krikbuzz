import type { AiPredictionView, PredictionBucket } from '@krikbuzz/shared';
import { getGroqConfig } from '../config.js';
import { bucketForRuns } from '../engine/predictionScoring.js';
import {
  AiOverPredictionModel,
  serializeAiPrediction,
  type AiOverPredictionFields,
} from '../models/AiOverPrediction.js';
import { BallModel, type BallFields } from '../models/Ball.js';
import { completeWithGroq } from './groqClient.js';

export interface StatisticalPredictionInput {
  matchId: string;
  simulationCycle: number;
  innings: 1 | 2;
  over: number;
  maxOvers: number;
  currentWickets: number;
}

export function computeStatisticalOverPrediction(params: {
  over: number;
  maxOvers: number;
  currentWickets: number;
  priorBalls: readonly Pick<BallFields, 'runs' | 'isLegal' | 'over'>[];
}): { bucket: PredictionBucket; reasoning: string } {
  const { over, maxOvers, currentWickets, priorBalls } = params;

  const totalPriorRuns = priorBalls.reduce((sum, b) => sum + b.runs, 0);
  const totalPriorLegalBalls = priorBalls.filter((b) => b.isLegal).length;

  // Use recent 12 legal balls if available, otherwise current innings rate or T20 par (8.0 RPO).
  const recentBalls = priorBalls.slice(-12);
  const recentRuns = recentBalls.reduce((sum, b) => sum + b.runs, 0);
  const recentLegal = recentBalls.filter((b) => b.isLegal).length;

  const inningsRunRate =
    totalPriorLegalBalls > 0 ? (totalPriorRuns * 6) / totalPriorLegalBalls : 8.0;
  const recentRunRate =
    recentLegal >= 6 ? (recentRuns * 6) / recentLegal : inningsRunRate;

  let projectedRuns = totalPriorLegalBalls > 0 ? recentRunRate * 0.6 + inningsRunRate * 0.4 : 8.0;

  let phaseLabel = 'middle overs';
  if (over < 6) {
    phaseLabel = 'powerplay';
    if (currentWickets <= 2) projectedRuns += 1.0;
  } else if (over >= Math.max(6, maxOvers - 4)) {
    phaseLabel = 'death overs';
    if (currentWickets <= 4) projectedRuns += 2.2;
  }

  if (currentWickets >= 7) {
    projectedRuns -= 2.0;
  } else if (currentWickets >= 5) {
    projectedRuns -= 1.0;
  }

  const clampedProjected = Math.max(2, Math.round(projectedRuns));
  const bucket = bucketForRuns(clampedProjected);

  const reasoning =
    totalPriorLegalBalls === 0
      ? `Pre-innings T20 ${phaseLabel} baseline projects ${bucket} runs for Over ${over + 1}.`
      : `Based on ${inningsRunRate.toFixed(2)} CRR (${recentRunRate.toFixed(2)} recent RPO) and ${currentWickets} wicket${currentWickets === 1 ? '' : 's'} in the ${phaseLabel}, statistical projection favors ${bucket} runs.`;

  return { bucket, reasoning };
}

const pendingPredictionExplanations = new Map<string, Promise<AiPredictionView>>();

export async function ensureAiOverPrediction(
  input: StatisticalPredictionInput,
): Promise<AiPredictionView> {
  const existing = await AiOverPredictionModel.findOne({
    matchId: input.matchId,
    simulationCycle: input.simulationCycle,
    innings: input.innings,
    over: input.over,
  }).lean<AiOverPredictionFields | null>();

  if (existing) {
    return serializeAiPrediction(existing);
  }

  const cacheKey = `${input.matchId}:${input.simulationCycle}:${input.innings}:${input.over}`;
  const inFlight = pendingPredictionExplanations.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const promise = computeAndStoreAiOverPrediction(input, cacheKey).finally(() => {
    pendingPredictionExplanations.delete(cacheKey);
  });
  pendingPredictionExplanations.set(cacheKey, promise);
  return promise;
}

async function computeAndStoreAiOverPrediction(
  input: StatisticalPredictionInput,
  cacheKey: string,
): Promise<AiPredictionView> {
  // Strictly query ONLY historical balls from earlier overs in this innings (never future balls).
  const priorBalls = await BallModel.find({
    matchId: input.matchId,
    simulationCycle: input.simulationCycle,
    innings: input.innings,
    over: { $lt: input.over },
  })
    .sort({ seq: 1 })
    .select('runs isLegal over')
    .lean<Pick<BallFields, 'runs' | 'isLegal' | 'over'>[]>();

  const computed = computeStatisticalOverPrediction({
    over: input.over,
    maxOvers: input.maxOvers,
    currentWickets: input.currentWickets,
    priorBalls,
  });

  let explanation = computed.reasoning;
  const cfg = getGroqConfig();
  if (cfg.apiKey) {
    const priorRuns = priorBalls.reduce((sum, b) => sum + b.runs, 0);
    const priorLegal = priorBalls.filter((b) => b.isLegal).length;
    const crr = priorLegal > 0 ? Number(((priorRuns * 6) / priorLegal).toFixed(2)) : 8.0;
    const phase =
      input.over < 6
        ? 'powerplay'
        : input.over >= Math.max(6, input.maxOvers - 4)
          ? 'death overs'
          : 'middle overs';
    try {
      const llmReasoning = await completeWithGroq(
        [
          {
            role: 'system',
            content:
              'You explain a pre-computed statistical cricket over prediction in 1 concise sentence. Use ONLY the provided statistical bucket and historical facts. Never change or contradict the selected bucket.',
          },
          {
            role: 'user',
            content: JSON.stringify({
              selectedBucket: computed.bucket,
              innings: input.innings,
              over: input.over + 1,
              phase,
              historicalRunRate: crr,
              wicketsDown: input.currentWickets,
            }),
          },
        ],
        {
          feature: 'crowd_explanation',
          matchId: input.matchId,
          maxTokens: 70,
          temperature: 0.2,
          maxRetries: 0,
          dedupeKey: `crowd:${cacheKey}`,
        },
      );
      if (llmReasoning.trim().length >= 10) {
        explanation = llmReasoning.replace(/\s+/g, ' ').trim().slice(0, 220);
      }
    } catch {
      // Keep deterministic statistical reasoning on timeout/error.
    }
  }

  const created = await AiOverPredictionModel.findOneAndUpdate(
    {
      matchId: input.matchId,
      simulationCycle: input.simulationCycle,
      innings: input.innings,
      over: input.over,
    },
    {
      $setOnInsert: {
        matchId: input.matchId,
        simulationCycle: input.simulationCycle,
        innings: input.innings,
        over: input.over,
        bucket: computed.bucket,
        reasoning: explanation,
        predictedAt: new Date(),
        actualRuns: null,
        actualBucket: null,
        pointsAwarded: null,
      },
    },
    { upsert: true, returnDocument: 'after' },
  ).lean<AiOverPredictionFields>();

  return serializeAiPrediction(created);
}
