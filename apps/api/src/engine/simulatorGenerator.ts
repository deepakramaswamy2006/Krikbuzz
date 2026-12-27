import type { BatterScore, ExtraType, WicketType } from '@krikbuzz/shared';
import type { BowlerInternalStats } from '../models/Match.js';
import type { DeliveryInput } from './scoring.js';

export const DEMO_MATCH_ID = 'demo';

export const DEMO_TEAMS = {
  team1: {
    name: 'Coastal Strikers',
    shortName: 'CST',
    batters: [
      'Dev Arman',
      'Rian Vale',
      'Aryan Nair',
      'Kabir Verma',
      'Zane Costa',
      'Rohan Pillai',
      'Imran Siddiqui',
      'Tejas Iyer',
      'Vikram Kulkarni',
      'Siddharth Rao',
      'Nikhil Deshmukh',
    ],
    bowlers: [
      'Vikram Kulkarni',
      'Siddharth Rao',
      'Nikhil Deshmukh',
      'Imran Siddiqui',
      'Tejas Iyer',
    ],
  },
  team2: {
    name: 'Metro Titans',
    shortName: 'MTT',
    batters: [
      'Ishaan Gill',
      'Arjun Khanna',
      'Karan Malhotra',
      'Raghav Menon',
      'Samarth Joshi',
      'Pranav Kapoor',
      'Neel Mercer',
      'Harsh Vardhan',
      'Yashwant Hegde',
      'Dhruv Sengupta',
      'Aniket Bose',
    ],
    bowlers: [
      'Neel Mercer',
      'Harsh Vardhan',
      'Yashwant Hegde',
      'Dhruv Sengupta',
      'Aniket Bose',
    ],
  },
} as const;

export function getRosterForTeam(teamName: string): {
  batters: readonly string[];
  bowlers: readonly string[];
} {
  if (teamName === DEMO_TEAMS.team1.name) {
    return { batters: DEMO_TEAMS.team1.batters, bowlers: DEMO_TEAMS.team1.bowlers };
  }
  return { batters: DEMO_TEAMS.team2.batters, bowlers: DEMO_TEAMS.team2.bowlers };
}

export function createInitialInningsRosterState(battingTeam: string, bowlingTeam: string): {
  currentBatters: BatterScore[];
  nextBatterIndex: number;
  bowlerStats: BowlerInternalStats[];
  currentBowlerName: string;
} {
  const battingRoster = getRosterForTeam(battingTeam).batters;
  const bowlingRoster = getRosterForTeam(bowlingTeam).bowlers;
  const openingBowler = bowlingRoster[0];

  return {
    currentBatters: [
      { name: battingRoster[0], runs: 0, balls: 0, fours: 0, sixes: 0, onStrike: true },
      { name: battingRoster[1], runs: 0, balls: 0, fours: 0, sixes: 0, onStrike: false },
    ],
    nextBatterIndex: 2,
    bowlerStats: [{ name: openingBowler, legalBalls: 0, runsConceded: 0, wickets: 0 }],
    currentBowlerName: openingBowler,
  };
}

/**
 * Deterministic PRNG (Mulberry32) seeded by cycle and sequence number so
 * simulator outputs are reproducible while providing varied cricket events.
 */
function seededRandom(simulationCycle: number, seq: number): () => number {
  let seed = ((simulationCycle * 2654435761) ^ (seq * 2246822519)) >>> 0;
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateDeterministicDelivery(params: {
  simulationCycle: number;
  seq: number;
  striker: string;
  nonStriker: string;
  bowler: string;
  wickets: number;
}): DeliveryInput & { commentaryInput: string } {
  const rng = seededRandom(params.simulationCycle, params.seq);
  const roll = rng();

  const { striker, nonStriker, bowler } = params;

  // Weighted T20 delivery outcomes covering all required cricket rules
  if (roll < 0.30) {
    return {
      batterRuns: 0,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
      commentaryInput: `${bowler} to ${striker}, dot ball defended cleanly.`,
    };
  }
  if (roll < 0.62) {
    return {
      batterRuns: 1,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
      commentaryInput: `${bowler} to ${striker}, tucked into the gap for a single.`,
    };
  }
  if (roll < 0.72) {
    return {
      batterRuns: 2,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
      commentaryInput: `${bowler} to ${striker}, pushed deep for a couple of runs.`,
    };
  }
  if (roll < 0.75) {
    return {
      batterRuns: 3,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
      commentaryInput: `${bowler} to ${striker}, timed well to the outfield, three runs.`,
    };
  }
  if (roll < 0.85) {
    return {
      batterRuns: 4,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
      commentaryInput: `${bowler} to ${striker}, FOUR! Cracked through the covers.`,
    };
  }
  if (roll < 0.90) {
    return {
      batterRuns: 6,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
      commentaryInput: `${bowler} to ${striker}, SIX! Sailed over long-on.`,
    };
  }
  if (roll < 0.93) {
    return {
      batterRuns: 0,
      extras: 1,
      extraType: 'wide',
      isLegal: false,
      isWicket: false,
      wicketType: 'none',
      commentaryInput: `${bowler} drifts down the leg side, called wide.`,
    };
  }
  if (roll < 0.95) {
    const offNoBallRuns = rng() < 0.4 ? 1 : 0;
    return {
      batterRuns: offNoBallRuns,
      extras: 1,
      extraType: 'no-ball',
      isLegal: false,
      isWicket: false,
      wicketType: 'none',
      commentaryInput: `${bowler} oversteps, no-ball signaled${offNoBallRuns ? ' plus one run' : ''}.`,
    };
  }
  if (roll < 0.965) {
    const extraType: ExtraType = rng() < 0.5 ? 'bye' : 'leg-bye';
    return {
      batterRuns: 0,
      extras: 1,
      extraType,
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
      commentaryInput: `${bowler} to ${striker}, 1 ${extraType} taken.`,
    };
  }

  // Wicket delivery (bowled, caught, lbw, stumped, or run-out)
  const wicketRoll = rng();
  let wicketType: WicketType = 'caught';
  let batterRuns = 0;
  let dismissedBatter = striker;
  let commentaryInput = `${bowler} to ${striker}, OUT! Caught in the deep.`;

  if (wicketRoll < 0.25) {
    wicketType = 'bowled';
    commentaryInput = `${bowler} to ${striker}, OUT! Clean bowled.`;
  } else if (wicketRoll < 0.45) {
    wicketType = 'lbw';
    commentaryInput = `${bowler} to ${striker}, OUT! Trapped in front, LBW.`;
  } else if (wicketRoll < 0.60) {
    wicketType = 'stumped';
    commentaryInput = `${bowler} to ${striker}, OUT! Sharp work behind the stumps, stumped.`;
  } else if (wicketRoll < 0.80) {
    wicketType = 'run-out';
    batterRuns = rng() < 0.5 ? 1 : 0;
    dismissedBatter = rng() < 0.3 && nonStriker ? nonStriker : striker;
    commentaryInput = `${bowler} to ${striker}, OUT! Direct hit at the stumps, ${dismissedBatter} is run out.`;
  }

  return {
    batterRuns,
    extras: 0,
    extraType: 'none',
    isLegal: true,
    isWicket: true,
    wicketType,
    dismissedBatter,
    commentaryInput,
  };
}
