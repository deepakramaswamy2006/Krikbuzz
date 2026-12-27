import type { BatterScore, ExtraType, WicketType } from '@krikbuzz/shared';
import type { BowlerInternalStats } from '../models/Match.js';

export interface DeliveryInput {
  batterRuns: number;
  extras: number;
  extraType: ExtraType;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: WicketType;
  dismissedBatter?: string;
}

export interface InningsState {
  innings: 1 | 2;
  runs: number;
  wickets: number;
  legalBalls: number;
  target: number | null;
  maxOvers: number;
}

export interface ScoreboardStepResult {
  over: number;
  ball: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  totalDeliveryRuns: number;
  inningsComplete: boolean;
  completionReason: 'all-out' | 'overs-complete' | 'target-chased' | null;
}

export function formatOvers(legalBalls: number): string {
  if (!Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new Error('legalBalls must be a non-negative integer.');
  }
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInCurrentOver = legalBalls % 6;
  return `${completedOvers}.${ballsInCurrentOver}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (runs < 0 || legalBalls < 0) {
    throw new Error('runs and legalBalls must be non-negative.');
  }
  if (legalBalls === 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function validateDelivery(delivery: DeliveryInput): void {
  if (!Number.isInteger(delivery.batterRuns) || delivery.batterRuns < 0 || delivery.batterRuns > 6) {
    throw new Error('batterRuns must be an integer between 0 and 6.');
  }
  if (!Number.isInteger(delivery.extras) || delivery.extras < 0) {
    throw new Error('extras must be a non-negative integer.');
  }

  switch (delivery.extraType) {
    case 'none':
      if (!delivery.isLegal) {
        throw new Error('Standard deliveries without extras must be legal.');
      }
      if (delivery.extras !== 0) {
        throw new Error('Standard deliveries cannot include extras.');
      }
      break;
    case 'wide':
      if (delivery.isLegal) {
        throw new Error('Wides do not count as legal deliveries.');
      }
      if (delivery.batterRuns !== 0) {
        throw new Error('Wides cannot award batter runs.');
      }
      if (delivery.extras < 1) {
        throw new Error('Wides must award at least 1 extra run.');
      }
      if (
        delivery.isWicket &&
        !['run-out', 'stumped', 'hit-wicket'].includes(delivery.wicketType)
      ) {
        throw new Error(`Wicket type ${delivery.wicketType} cannot occur on a wide.`);
      }
      break;
    case 'no-ball':
      if (delivery.isLegal) {
        throw new Error('No-balls do not count as legal deliveries.');
      }
      if (delivery.extras < 1) {
        throw new Error('No-balls must award at least 1 extra run.');
      }
      if (delivery.isWicket && delivery.wicketType !== 'run-out') {
        throw new Error(`Wicket type ${delivery.wicketType} cannot occur on a no-ball.`);
      }
      break;
    case 'bye':
    case 'leg-bye':
      if (!delivery.isLegal) {
        throw new Error(`${delivery.extraType} deliveries count as legal deliveries.`);
      }
      if (delivery.batterRuns !== 0) {
        throw new Error(`${delivery.extraType} deliveries cannot award batter runs.`);
      }
      if (delivery.extras < 1) {
        throw new Error(`${delivery.extraType} deliveries must award at least 1 extra run.`);
      }
      break;
  }

  if (delivery.isWicket) {
    if (delivery.wicketType === 'none') {
      throw new Error('A wicket delivery must specify a wicketType.');
    }
    if (!delivery.dismissedBatter?.trim()) {
      throw new Error('A wicket delivery must specify dismissedBatter.');
    }
  } else if (delivery.wicketType !== 'none') {
    throw new Error('Non-wicket deliveries must have wicketType "none".');
  }
}

export function applyDeliveryToInnings(
  state: InningsState,
  delivery: DeliveryInput,
): ScoreboardStepResult {
  validateDelivery(delivery);

  if (state.wickets >= 10) {
    throw new Error('Cannot apply delivery after team is all out.');
  }
  if (state.legalBalls >= state.maxOvers * 6) {
    throw new Error('Cannot apply delivery after maximum overs are completed.');
  }
  if (state.innings === 2 && state.target !== null && state.runs >= state.target) {
    throw new Error('Cannot apply delivery after target has been chased.');
  }

  const over = Math.floor(state.legalBalls / 6);
  const ball = (state.legalBalls % 6) + 1;
  const totalDeliveryRuns = delivery.batterRuns + delivery.extras;
  const newRuns = state.runs + totalDeliveryRuns;
  const newWickets = state.wickets + (delivery.isWicket ? 1 : 0);
  const newLegalBalls = state.legalBalls + (delivery.isLegal ? 1 : 0);
  const overs = formatOvers(newLegalBalls);
  const runRate = calculateRunRate(newRuns, newLegalBalls);

  let completionReason: ScoreboardStepResult['completionReason'] = null;
  if (state.innings === 2 && state.target !== null && newRuns >= state.target) {
    completionReason = 'target-chased';
  } else if (newWickets >= 10) {
    completionReason = 'all-out';
  } else if (newLegalBalls >= state.maxOvers * 6) {
    completionReason = 'overs-complete';
  }

  return {
    over,
    ball,
    runs: newRuns,
    wickets: newWickets,
    legalBalls: newLegalBalls,
    overs,
    runRate,
    totalDeliveryRuns,
    inningsComplete: completionReason !== null,
    completionReason,
  };
}

export function updateBattersAndBowlers(params: {
  batters: BatterScore[];
  nextBatterIndex: number;
  battingOrder: readonly string[];
  bowlerStats: BowlerInternalStats[];
  currentBowlerName: string;
  bowlingOrder: readonly string[];
  delivery: DeliveryInput;
  newLegalBalls: number;
  inningsComplete: boolean;
}): {
  batters: BatterScore[];
  nextBatterIndex: number;
  bowlerStats: BowlerInternalStats[];
  currentBowlerName: string;
} {
  const {
    battingOrder,
    bowlingOrder,
    currentBowlerName,
    delivery,
    newLegalBalls,
    inningsComplete,
  } = params;

  const batters = params.batters.map((b) => ({ ...b }));
  let nextBatterIndex = params.nextBatterIndex;
  const bowlerStats = params.bowlerStats.map((b) => ({ ...b }));

  const strikerIdx = batters.findIndex((b) => b.onStrike);
  const activeStrikerIdx = strikerIdx >= 0 ? strikerIdx : 0;

  if (batters[activeStrikerIdx]) {
    const striker = batters[activeStrikerIdx];
    striker.runs += delivery.batterRuns;
    // Wides do not count as a ball faced by the batter; legal balls and no-balls do.
    if (delivery.extraType !== 'wide') {
      striker.balls += 1;
    }
    if (delivery.batterRuns === 4) striker.fours += 1;
    if (delivery.batterRuns === 6) striker.sixes += 1;
  }

  // Update bowler statistics (byes & leg-byes do not count as runs conceded; run-outs are not bowler wickets)
  let bowlerEntry = bowlerStats.find((b) => b.name === currentBowlerName);
  if (!bowlerEntry) {
    bowlerEntry = {
      name: currentBowlerName,
      legalBalls: 0,
      runsConceded: 0,
      wickets: 0,
    };
    bowlerStats.push(bowlerEntry);
  }
  if (delivery.isLegal) {
    bowlerEntry.legalBalls += 1;
  }
  const bowlerChargedRuns =
    delivery.extraType === 'bye' || delivery.extraType === 'leg-bye'
      ? 0
      : delivery.batterRuns + delivery.extras;
  bowlerEntry.runsConceded += bowlerChargedRuns;
  if (delivery.isWicket && delivery.wicketType !== 'run-out') {
    bowlerEntry.wickets += 1;
  }

  // Rotate strike on odd running runs (for wides/byes/leg-byes/batter runs excluding the 1-run penalty on wide/no-ball)
  const runningRuns =
    delivery.extraType === 'wide' || delivery.extraType === 'no-ball'
      ? delivery.batterRuns + Math.max(0, delivery.extras - 1)
      : delivery.batterRuns + delivery.extras;
  if (runningRuns % 2 === 1 && batters.length === 2) {
    batters[0].onStrike = !batters[0].onStrike;
    batters[1].onStrike = !batters[1].onStrike;
  }

  // Handle wicket replacement
  if (delivery.isWicket) {
    const outIdx = batters.findIndex((b) => b.name === delivery.dismissedBatter);
    const replaceIdx = outIdx >= 0 ? outIdx : activeStrikerIdx;
    const wasOnStrike = batters[replaceIdx]?.onStrike ?? true;

    if (nextBatterIndex < battingOrder.length) {
      batters[replaceIdx] = {
        name: battingOrder[nextBatterIndex],
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        onStrike: wasOnStrike,
      };
      nextBatterIndex += 1;
    } else if (replaceIdx >= 0) {
      batters.splice(replaceIdx, 1);
    }
  }

  // End-of-over rotation
  let nextBowlerName = currentBowlerName;
  if (delivery.isLegal && newLegalBalls > 0 && newLegalBalls % 6 === 0 && !inningsComplete) {
    if (batters.length === 2) {
      batters[0].onStrike = !batters[0].onStrike;
      batters[1].onStrike = !batters[1].onStrike;
    }
    const completedOvers = Math.floor(newLegalBalls / 6);
    nextBowlerName = bowlingOrder[completedOvers % bowlingOrder.length];
    if (!bowlerStats.some((b) => b.name === nextBowlerName)) {
      bowlerStats.push({
        name: nextBowlerName,
        legalBalls: 0,
        runsConceded: 0,
        wickets: 0,
      });
    }
  }

  return {
    batters,
    nextBatterIndex,
    bowlerStats,
    currentBowlerName: nextBowlerName,
  };
}
