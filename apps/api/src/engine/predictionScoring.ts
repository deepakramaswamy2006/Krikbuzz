import type { PredictionBucket } from '@krikbuzz/shared';
import type { BallFields } from '../models/Ball.js';

export function bucketForRuns(runs: number): PredictionBucket {
  if (!Number.isFinite(runs) || runs < 0) {
    throw new Error('Over runs must be a non-negative number.');
  }
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function areBucketsAdjacent(a: PredictionBucket, b: PredictionBucket): boolean {
  if (a === b) return false;
  return a === '6-10' || b === '6-10';
}

export function scorePrediction(
  predictedBucket: PredictionBucket,
  actualRuns: number,
): {
  actualBucket: PredictionBucket;
  pointsAwarded: 0 | 3 | 10;
  isExact: boolean;
} {
  const actualBucket = bucketForRuns(actualRuns);

  if (predictedBucket === actualBucket) {
    return { actualBucket, pointsAwarded: 10, isExact: true };
  }

  if (areBucketsAdjacent(predictedBucket, actualBucket)) {
    return { actualBucket, pointsAwarded: 3, isExact: false };
  }

  return { actualBucket, pointsAwarded: 0, isExact: false };
}

/**
 * Calculates total runs scored in an over from persisted Ball documents,
 * including batter runs, wides, no-balls, byes, leg-byes, and any other extras.
 */
export function calculateOverRuns(
  balls: readonly Pick<BallFields, 'runs' | 'batterRuns' | 'extras'>[],
): number {
  let total = 0;
  for (const ball of balls) {
    const computed = ball.batterRuns + ball.extras;
    total += Math.max(ball.runs, computed);
  }
  return total;
}
