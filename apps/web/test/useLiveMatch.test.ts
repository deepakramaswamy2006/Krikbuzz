// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { BallEvent, MatchDetail } from '@krikbuzz/shared';
import { useLiveMatch } from '../src/hooks/useLiveMatch';
import { matchesApi } from '../src/lib/api';

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  private openListeners: Array<() => void> = [];

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: () => void) {
    if (type === 'open') this.openListeners.push(listener);
  }

  emitOpen() {
    this.readyState = MockWebSocket.OPEN;
    for (const fn of this.openListeners.splice(0)) fn();
    this.onopen?.(new Event('open'));
  }

  emitBall(seq: number, ball: BallEvent) {
    this.onmessage?.(
      new MessageEvent('message', {
        data: JSON.stringify({ type: 'ball', seq, ball }),
      }),
    );
  }

  emitClose() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close'));
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
  }
}

function makeMatch(overrides?: Partial<MatchDetail>): MatchDetail {
  return {
    matchId: 'demo',
    title: 'Coastal Strikers vs Metro Titans',
    status: 'INNINGS_1',
    format: 'T20',
    venue: 'Harbour Oval',
    maxOvers: 20,
    team1: { name: 'Coastal Strikers', shortName: 'CST' },
    team2: { name: 'Metro Titans', shortName: 'MTT' },
    currentInnings: 1,
    battingTeam: 'Coastal Strikers',
    bowlingTeam: 'Metro Titans',
    runs: 10,
    wickets: 0,
    legalBalls: 6,
    overs: '1.0',
    runRate: 10,
    target: null,
    inningsHistory: [],
    currentBatters: [
      { name: 'Dev Arman', runs: 6, balls: 4, fours: 1, sixes: 0, onStrike: true },
      { name: 'Rian Vale', runs: 4, balls: 2, fours: 0, sixes: 0, onStrike: false },
    ],
    currentBowler: {
      name: 'Neel Mercer',
      legalBalls: 6,
      overs: '1.0',
      runsConceded: 10,
      wickets: 0,
    },
    simulationCycle: 1,
    lastSeq: 6,
    startedAt: '2026-12-27T04:00:00.000Z',
    updatedAt: '2026-12-27T04:00:15.000Z',
    ...overrides,
  };
}

function makeBall(seq: number, runs = 4): BallEvent {
  const legalBallsBefore = seq - 1;
  return {
    matchId: 'demo',
    seq,
    innings: 1,
    over: Math.floor(legalBallsBefore / 6),
    ball: (legalBallsBefore % 6) + 1,
    battingTeam: 'Coastal Strikers',
    bowlingTeam: 'Metro Titans',
    batter: 'Dev Arman',
    bowler: 'Neel Mercer',
    runs,
    batterRuns: runs,
    extras: 0,
    extraType: 'none',
    isLegal: true,
    isWicket: false,
    wicketType: 'none',
    commentaryInput: `Ball ${seq} for ${runs}`,
    timestamp: '2026-12-27T04:00:18.000Z',
    simulationCycle: 1,
  };
}

describe('useLiveMatch WebSocket client hook', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('loads HTTP snapshot, updates scoreboard via WebSocket, ignores duplicates, and cleans up on unmount', async () => {
    const initialMatch = makeMatch({ lastSeq: 6, runs: 10, legalBalls: 6, overs: '1.0' });
    const initialBalls = [makeBall(6, 2)];

    vi.spyOn(matchesApi, 'getMatch').mockResolvedValue({
      match: initialMatch,
      recentBalls: initialBalls,
    });
    vi.spyOn(matchesApi, 'getBalls').mockResolvedValue({ balls: initialBalls });

    const { result, unmount } = renderHook(() =>
      useLiveMatch('demo', { baseReconnectDelayMs: 30, maxReconnectDelayMs: 60 }),
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.match?.runs).toBe(10);
    expect(result.current.lastSeq).toBe(6);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0].url).toContain('/ws?matchId=demo&since=6');

    act(() => {
      MockWebSocket.instances[0].emitOpen();
    });
    expect(result.current.connectionStatus).toBe('LIVE');

    // Live ball 7 updates scoreboard in real time
    act(() => {
      MockWebSocket.instances[0].emitBall(7, makeBall(7, 4));
    });
    expect(result.current.match?.runs).toBe(14);
    expect(result.current.match?.overs).toBe('1.1');
    expect(result.current.lastSeq).toBe(7);
    expect(result.current.balls.map((b) => b.seq)).toEqual([6, 7]);

    // Duplicate ball 7 is ignored
    act(() => {
      MockWebSocket.instances[0].emitBall(7, makeBall(7, 4));
    });
    expect(result.current.match?.runs).toBe(14);
    expect(result.current.balls).toHaveLength(2);

    // Unmount closes the active WebSocket cleanly
    const socket = MockWebSocket.instances[0];
    unmount();
    expect(socket.readyState).toBe(MockWebSocket.CLOSED);
  });

  it('recovers via HTTP when a sequence gap is detected and reconnects from lastSeq after disconnect', async () => {
    const initialMatch = makeMatch({ lastSeq: 6, runs: 10, legalBalls: 6, overs: '1.0' });
    const getMatchSpy = vi
      .spyOn(matchesApi, 'getMatch')
      .mockResolvedValueOnce({ match: initialMatch, recentBalls: [makeBall(6, 2)] })
      .mockResolvedValueOnce({
        match: makeMatch({ lastSeq: 9, runs: 19, legalBalls: 9, overs: '1.3' }),
        recentBalls: [makeBall(7, 1), makeBall(8, 4), makeBall(9, 4)],
      });
    const getBallsSpy = vi
      .spyOn(matchesApi, 'getBalls')
      .mockResolvedValueOnce({ balls: [makeBall(6, 2)] })
      .mockResolvedValueOnce({ balls: [makeBall(7, 1), makeBall(8, 4), makeBall(9, 4)] });

    const { result, unmount } = renderHook(() =>
      useLiveMatch('demo', {
        baseReconnectDelayMs: 30,
        maxReconnectDelayMs: 60,
        httpFallbackIntervalMs: 5000,
      }),
    );

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    act(() => {
      MockWebSocket.instances[0].emitOpen();
    });

    // Gap: lastSeq is 6, event arrives with seq 9 -> triggers HTTP recovery
    act(() => {
      MockWebSocket.instances[0].emitBall(9, makeBall(9, 4));
    });

    await waitFor(() => expect(result.current.lastSeq).toBe(9));
    expect(getMatchSpy).toHaveBeenCalledTimes(2);
    expect(getBallsSpy).toHaveBeenCalledWith('demo', 6, 200);
    expect(result.current.match?.runs).toBe(19);
    expect(result.current.balls.map((b) => b.seq)).toEqual([6, 7, 8, 9]);

    // Disconnect triggers RECONNECTING and reconnects with since=9
    act(() => {
      MockWebSocket.instances[0].emitClose();
    });
    expect(result.current.connectionStatus).toBe('RECONNECTING');

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(2));
    expect(MockWebSocket.instances[1].url).toContain('/ws?matchId=demo&since=9');

    act(() => {
      MockWebSocket.instances[1].emitOpen();
    });
    expect(result.current.connectionStatus).toBe('LIVE');

    unmount();
  });
});
