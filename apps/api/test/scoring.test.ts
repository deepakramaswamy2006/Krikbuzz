import { describe, expect, it } from 'vitest';
import {
  applyDeliveryToInnings,
  calculateRunRate,
  formatOvers,
  updateBattersAndBowlers,
} from '../src/engine/scoring.js';
import { DEMO_TEAMS, createInitialInningsRosterState } from '../src/engine/simulatorGenerator.js';

describe('Cricket scoring engine', () => {
  it('formats cricket overs from legal balls only', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(9)).toBe('1.3');
    expect(formatOvers(120)).toBe('20.0');
  });

  it('calculates run rate from total innings runs divided by legal overs', () => {
    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(36, 24)).toBe(9);
    expect(calculateRunRate(124, 86)).toBe(8.65);
  });

  it('handles dot, single, boundary four, and six accurately', () => {
    let state = { innings: 1 as const, runs: 0, wickets: 0, legalBalls: 0, target: null, maxOvers: 20 };

    const dot = applyDeliveryToInnings(state, {
      batterRuns: 0,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
    });
    expect(dot.runs).toBe(0);
    expect(dot.legalBalls).toBe(1);
    expect(dot.overs).toBe('0.1');

    state = { ...state, runs: dot.runs, legalBalls: dot.legalBalls };
    const single = applyDeliveryToInnings(state, {
      batterRuns: 1,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
    });
    expect(single.runs).toBe(1);
    expect(single.overs).toBe('0.2');

    state = { ...state, runs: single.runs, legalBalls: single.legalBalls };
    const four = applyDeliveryToInnings(state, {
      batterRuns: 4,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
    });
    expect(four.runs).toBe(5);
    expect(four.overs).toBe('0.3');

    state = { ...state, runs: four.runs, legalBalls: four.legalBalls };
    const six = applyDeliveryToInnings(state, {
      batterRuns: 6,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
    });
    expect(six.runs).toBe(11);
    expect(six.overs).toBe('0.4');
    expect(six.runRate).toBe(16.5);
  });

  it('handles wides and no-balls without advancing legalBalls', () => {
    const state = { innings: 1 as const, runs: 10, wickets: 0, legalBalls: 5, target: null, maxOvers: 20 };

    const wide = applyDeliveryToInnings(state, {
      batterRuns: 0,
      extras: 1,
      extraType: 'wide',
      isLegal: false,
      isWicket: false,
      wicketType: 'none',
    });
    expect(wide.runs).toBe(11);
    expect(wide.legalBalls).toBe(5);
    expect(wide.overs).toBe('0.5');

    const noBall = applyDeliveryToInnings(
      { ...state, runs: wide.runs, legalBalls: wide.legalBalls },
      {
        batterRuns: 4,
        extras: 1,
        extraType: 'no-ball',
        isLegal: false,
        isWicket: false,
        wicketType: 'none',
      },
    );
    expect(noBall.runs).toBe(16);
    expect(noBall.legalBalls).toBe(5);
    expect(noBall.overs).toBe('0.5');
  });

  it('handles byes and leg-byes as legal balls without charging bowler runs', () => {
    const roster = createInitialInningsRosterState(DEMO_TEAMS.team1.name, DEMO_TEAMS.team2.name);
    const state = { innings: 1 as const, runs: 0, wickets: 0, legalBalls: 0, target: null, maxOvers: 20 };

    const bye = applyDeliveryToInnings(state, {
      batterRuns: 0,
      extras: 2,
      extraType: 'bye',
      isLegal: true,
      isWicket: false,
      wicketType: 'none',
    });
    expect(bye.runs).toBe(2);
    expect(bye.legalBalls).toBe(1);
    expect(bye.overs).toBe('0.1');

    const legByeDelivery = {
      batterRuns: 0,
      extras: 1,
      extraType: 'leg-bye' as const,
      isLegal: true,
      isWicket: false,
      wicketType: 'none' as const,
    };
    const legBye = applyDeliveryToInnings(
      { ...state, runs: bye.runs, legalBalls: bye.legalBalls },
      legByeDelivery,
    );
    expect(legBye.runs).toBe(3);
    expect(legBye.legalBalls).toBe(2);

    const participants = updateBattersAndBowlers({
      batters: roster.currentBatters,
      nextBatterIndex: roster.nextBatterIndex,
      battingOrder: DEMO_TEAMS.team1.batters,
      bowlerStats: roster.bowlerStats,
      currentBowlerName: roster.currentBowlerName,
      bowlingOrder: DEMO_TEAMS.team2.bowlers,
      delivery: legByeDelivery,
      newLegalBalls: legBye.legalBalls,
      inningsComplete: false,
    });
    expect(participants.bowlerStats[0].runsConceded).toBe(0);
    expect(participants.bowlerStats[0].legalBalls).toBe(1);
  });

  it('handles bowler wickets and run-outs on legal deliveries accurately', () => {
    const roster = createInitialInningsRosterState(DEMO_TEAMS.team1.name, DEMO_TEAMS.team2.name);
    const state = { innings: 1 as const, runs: 20, wickets: 0, legalBalls: 10, target: null, maxOvers: 20 };

    const runOutDelivery = {
      batterRuns: 1,
      extras: 0,
      extraType: 'none' as const,
      isLegal: true,
      isWicket: true,
      wicketType: 'run-out' as const,
      dismissedBatter: roster.currentBatters[0].name,
    };
    const step1 = applyDeliveryToInnings(state, runOutDelivery);
    expect(step1.runs).toBe(21);
    expect(step1.wickets).toBe(1);
    expect(step1.legalBalls).toBe(11);

    const p1 = updateBattersAndBowlers({
      batters: roster.currentBatters,
      nextBatterIndex: roster.nextBatterIndex,
      battingOrder: DEMO_TEAMS.team1.batters,
      bowlerStats: roster.bowlerStats,
      currentBowlerName: roster.currentBowlerName,
      bowlingOrder: DEMO_TEAMS.team2.bowlers,
      delivery: runOutDelivery,
      newLegalBalls: step1.legalBalls,
      inningsComplete: false,
    });
    // Run-out is not credited to the bowler, and brings in batter #3
    expect(p1.bowlerStats[0].wickets).toBe(0);
    expect(p1.batters.some((b) => b.name === DEMO_TEAMS.team1.batters[2])).toBe(true);

    const bowledDelivery = {
      batterRuns: 0,
      extras: 0,
      extraType: 'none' as const,
      isLegal: true,
      isWicket: true,
      wicketType: 'bowled' as const,
      dismissedBatter: p1.batters[0].name,
    };
    const step2 = applyDeliveryToInnings(
      { ...state, runs: step1.runs, wickets: step1.wickets, legalBalls: step1.legalBalls },
      bowledDelivery,
    );
    const p2 = updateBattersAndBowlers({
      batters: p1.batters,
      nextBatterIndex: p1.nextBatterIndex,
      battingOrder: DEMO_TEAMS.team1.batters,
      bowlerStats: p1.bowlerStats,
      currentBowlerName: p1.currentBowlerName,
      bowlingOrder: DEMO_TEAMS.team2.bowlers,
      delivery: bowledDelivery,
      newLegalBalls: step2.legalBalls,
      inningsComplete: false,
    });
    expect(p2.bowlerStats[0].wickets).toBe(1);
  });

  it('detects innings completion via overs, all-out, and second-innings target chase', () => {
    const oversEnd = applyDeliveryToInnings(
      { innings: 1, runs: 150, wickets: 4, legalBalls: 119, target: null, maxOvers: 20 },
      { batterRuns: 2, extras: 0, extraType: 'none', isLegal: true, isWicket: false, wicketType: 'none' },
    );
    expect(oversEnd.inningsComplete).toBe(true);
    expect(oversEnd.completionReason).toBe('overs-complete');
    expect(oversEnd.overs).toBe('20.0');

    const allOut = applyDeliveryToInnings(
      { innings: 1, runs: 95, wickets: 9, legalBalls: 60, target: null, maxOvers: 20 },
      {
        batterRuns: 0,
        extras: 0,
        extraType: 'none',
        isLegal: true,
        isWicket: true,
        wicketType: 'caught',
        dismissedBatter: 'Tailender',
      },
    );
    expect(allOut.inningsComplete).toBe(true);
    expect(allOut.completionReason).toBe('all-out');

    const chased = applyDeliveryToInnings(
      { innings: 2, runs: 149, wickets: 3, legalBalls: 100, target: 152, maxOvers: 20 },
      { batterRuns: 4, extras: 0, extraType: 'none', isLegal: true, isWicket: false, wicketType: 'none' },
    );
    expect(chased.inningsComplete).toBe(true);
    expect(chased.completionReason).toBe('target-chased');
  });

  it('rejects invalid cricket deliveries such as legal wides or runs on wides', () => {
    expect(() =>
      applyDeliveryToInnings(
        { innings: 1, runs: 0, wickets: 0, legalBalls: 0, target: null, maxOvers: 20 },
        { batterRuns: 0, extras: 1, extraType: 'wide', isLegal: true, isWicket: false, wicketType: 'none' },
      ),
    ).toThrow(/legal/i);
  });
});
