import { websocketOrigin } from '../lib/endpoints';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  wsServerEventSchema,
  type BallEvent,
  type MatchDetail,
  type WsBallEvent,
  type WsServerEvent,
} from '@krikbuzz/shared';
import { ApiError, getStoredAuthToken, matchesApi } from '../lib/api';
import { useDemoStore } from '../store/demoStore';

export type LiveMatchDomainEvent = Exclude<WsServerEvent, WsBallEvent>;
type MatchEventListener = (event: LiveMatchDomainEvent) => void;

const matchEventListeners = new Map<string, Set<MatchEventListener>>();

export function subscribeMatchEvents(
  matchId: string,
  listener: MatchEventListener,
): () => void {
  let set = matchEventListeners.get(matchId);
  if (!set) {
    set = new Set();
    matchEventListeners.set(matchId, set);
  }
  set.add(listener);
  return () => {
    const current = matchEventListeners.get(matchId);
    if (current) {
      current.delete(listener);
      if (current.size === 0) matchEventListeners.delete(matchId);
    }
  };
}

function emitMatchDomainEvent(matchId: string, event: LiveMatchDomainEvent): void {
  const listeners = matchEventListeners.get(matchId);
  if (!listeners) return;
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch {
      // Never break WebSocket message loop on subscriber error.
    }
  }
}

export type LiveConnectionStatus = 'LIVE' | 'RECONNECTING' | 'OFFLINE';

export interface UseLiveMatchOptions {
  enabled?: boolean;
  wsBaseUrl?: string;
  maxReconnectAttempts?: number;
  baseReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  httpFallbackIntervalMs?: number;
}

export interface UseLiveMatchResult {
  match: MatchDetail | null;
  balls: BallEvent[];
  connectionStatus: LiveConnectionStatus;
  isLoading: boolean;
  error: Error | null;
  lastSeq: number;
  retry: () => void;
}

const DEFAULT_MAX_RECONNECT_ATTEMPTS = 8;
const DEFAULT_BASE_RECONNECT_MS = 1000;
const DEFAULT_MAX_RECONNECT_MS = 30_000;
const DEFAULT_HTTP_FALLBACK_MS = 3000;
const MAX_CLIENT_BALLS = 200;

export function computeWsReconnectDelayMs(
  attempt: number,
  baseMs = DEFAULT_BASE_RECONNECT_MS,
  maxMs = DEFAULT_MAX_RECONNECT_MS,
): number {
  const exponential = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.max(25, Math.round(exponential * jitter));
}

export function buildMatchWebSocketUrl(
  matchId: string,
  since: number,
  baseUrlOverride?: string,
): string {
  const params = new URLSearchParams({
    matchId,
    since: String(Math.max(0, since)),
  });

  if (baseUrlOverride) {
    const cleanBase = baseUrlOverride.replace(/\/$/, '');
    return `${cleanBase}/ws?${params.toString()}`;
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?${params.toString()}`;
}

export function formatOversFromLegalBalls(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function applyBallToMatchDetail(
  prev: MatchDetail,
  ball: BallEvent,
): { next: MatchDetail; needsSnapshotRefresh: boolean } {
  if (ball.seq <= prev.lastSeq) {
    return { next: prev, needsSnapshotRefresh: false };
  }

  const isNewInningsOrCycle =
    ball.simulationCycle !== prev.simulationCycle ||
    ball.innings !== prev.currentInnings;

  if (isNewInningsOrCycle) {
    const legalBalls = ball.isLegal ? 1 : 0;
    const wickets = ball.isWicket ? 1 : 0;
    const runs = ball.runs;
    return {
      next: {
        ...prev,
        status: ball.innings === 2 ? 'INNINGS_2' : 'INNINGS_1',
        currentInnings: ball.innings,
        battingTeam: ball.battingTeam,
        bowlingTeam: ball.bowlingTeam,
        runs,
        wickets,
        legalBalls,
        overs: formatOversFromLegalBalls(legalBalls),
        runRate: calculateRunRate(runs, legalBalls),
        target: ball.innings === 1 ? null : prev.target,
        inningsHistory: ball.simulationCycle !== prev.simulationCycle ? [] : prev.inningsHistory,
        simulationCycle: ball.simulationCycle,
        lastSeq: ball.seq,
        updatedAt: ball.timestamp,
      },
      needsSnapshotRefresh: true,
    };
  }

  const runs = prev.runs + ball.runs;
  const wickets = Math.min(10, prev.wickets + (ball.isWicket ? 1 : 0));
  const legalBalls = prev.legalBalls + (ball.isLegal ? 1 : 0);
  const overs = formatOversFromLegalBalls(legalBalls);
  const runRate = calculateRunRate(runs, legalBalls);

  const runningRuns =
    ball.extraType === 'wide' || ball.extraType === 'no-ball'
      ? ball.batterRuns + Math.max(0, ball.extras - 1)
      : ball.batterRuns + ball.extras;

  let currentBatters = prev.currentBatters.map((batter) => {
    if (batter.name !== ball.batter) return { ...batter };
    return {
      ...batter,
      runs: batter.runs + ball.batterRuns,
      balls: ball.extraType !== 'wide' ? batter.balls + 1 : batter.balls,
      fours: batter.fours + (ball.batterRuns === 4 ? 1 : 0),
      sixes: batter.sixes + (ball.batterRuns === 6 ? 1 : 0),
    };
  });

  if (runningRuns % 2 === 1 && currentBatters.length === 2) {
    currentBatters = [
      { ...currentBatters[0], onStrike: !currentBatters[0].onStrike },
      { ...currentBatters[1], onStrike: !currentBatters[1].onStrike },
    ];
  }

  const currentBowler =
    prev.currentBowler && prev.currentBowler.name === ball.bowler
      ? {
          ...prev.currentBowler,
          legalBalls: prev.currentBowler.legalBalls + (ball.isLegal ? 1 : 0),
          overs: formatOversFromLegalBalls(
            prev.currentBowler.legalBalls + (ball.isLegal ? 1 : 0),
          ),
          runsConceded:
            prev.currentBowler.runsConceded +
            (ball.extraType === 'bye' || ball.extraType === 'leg-bye' ? 0 : ball.runs),
          wickets:
            prev.currentBowler.wickets + (ball.isWicket && ball.wicketType !== 'run-out' ? 1 : 0),
        }
      : prev.currentBowler;

  const inningsComplete =
    wickets >= 10 ||
    legalBalls >= prev.maxOvers * 6 ||
    (prev.currentInnings === 2 && prev.target !== null && runs >= prev.target);

  const overEnded = ball.isLegal && legalBalls > 0 && legalBalls % 6 === 0;
  const needsSnapshotRefresh =
    ball.isWicket ||
    overEnded ||
    inningsComplete ||
    !prev.currentBowler ||
    prev.currentBowler.name !== ball.bowler;

  return {
    next: {
      ...prev,
      runs,
      wickets,
      legalBalls,
      overs,
      runRate,
      currentBatters,
      currentBowler,
      lastSeq: ball.seq,
      updatedAt: ball.timestamp,
    },
    needsSnapshotRefresh,
  };
}

function mergeCycleBalls(
  existing: BallEvent[],
  incoming: BallEvent[],
  cycle: number,
): BallEvent[] {
  const bySeq = new Map<number, BallEvent>();
  for (const ball of existing) {
    if (ball.simulationCycle === cycle) {
      bySeq.set(ball.seq, ball);
    }
  }
  for (const ball of incoming) {
    if (ball.simulationCycle === cycle) {
      bySeq.set(ball.seq, ball);
    }
  }
  return Array.from(bySeq.values())
    .sort((a, b) => a.seq - b.seq)
    .slice(-MAX_CLIENT_BALLS);
}

export function useLiveMatch(
  matchId: string,
  options?: UseLiveMatchOptions,
): UseLiveMatchResult {
  const enabled = options?.enabled ?? true;
  const maxReconnectAttempts = options?.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS;
  const baseReconnectDelayMs = options?.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_MS;
  const maxReconnectDelayMs = options?.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_MS;
  const httpFallbackIntervalMs = options?.httpFallbackIntervalMs ?? DEFAULT_HTTP_FALLBACK_MS;
  const wsBaseUrl = options?.wsBaseUrl ?? websocketOrigin();

  const [match, setMatch] = useState<MatchDetail | null>(null);
  const [balls, setBalls] = useState<BallEvent[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<LiveConnectionStatus>('RECONNECTING');
  const [isLoading, setIsLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<Error | null>(null);
  const [lastSeq, setLastSeq] = useState<number>(0);
  const [sessionEpoch, setSessionEpoch] = useState(0);

  const lastSeqRef = useRef<number>(0);
  const recoveringRef = useRef<boolean>(false);

  const syncSnapshot = useCallback(
    async (sinceOverride?: number): Promise<{ match: MatchDetail; maxSeq: number } | null> => {
      const detail = await matchesApi.getMatch(matchId);
      const since = sinceOverride ?? lastSeqRef.current;

      let recoveredBalls = detail.recentBalls;
      if (detail.match.lastSeq > since) {
        try {
          let cursor = since;
          const fetched: BallEvent[] = [];
          for (let page = 0; page < 10; page++) {
            const pageRes = await matchesApi.getBalls(matchId, cursor, 200);
            if (pageRes.balls.length === 0) break;
            fetched.push(...pageRes.balls);
            cursor = pageRes.balls[pageRes.balls.length - 1].seq;
            if (pageRes.balls.length < 200) break;
          }
          if (fetched.length > 0) {
            recoveredBalls = fetched;
          }
        } catch {
          // Fall back to recentBalls included in detail response
        }
      }

      const maxBallSeq = recoveredBalls.reduce((max, b) => Math.max(max, b.seq), 0);
      const nextLastSeq = Math.max(lastSeqRef.current, detail.match.lastSeq, maxBallSeq);
      lastSeqRef.current = nextLastSeq;
      setLastSeq(nextLastSeq);
      setMatch(detail.match);
      setBalls((prev) => mergeCycleBalls(prev, recoveredBalls, detail.match.simulationCycle));
      setError(null);
      setIsLoading(false);

      return { match: detail.match, maxSeq: nextLastSeq };
    },
    [matchId],
  );

  const retry = useCallback(() => {
    setError(null);
    setIsLoading(true);
    setConnectionStatus('RECONNECTING');
    setSessionEpoch((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setIsLoading(false);
      return;
    }

    void sessionEpoch;
    let cancelled = false;
    let activeSocket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
    let reconnectAttempts = 0;

    lastSeqRef.current = 0;
    setLastSeq(0);
    setMatch(null);
    setBalls([]);
    setError(null);
    setIsLoading(true);
    setConnectionStatus('RECONNECTING');

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (fallbackPollTimer) {
        clearInterval(fallbackPollTimer);
        fallbackPollTimer = null;
      }
    };

    const closeSocketSafely = (ws: WebSocket | null) => {
      if (!ws) return;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.CONNECTING) {
        // Defer closing until handshake finishes to avoid StrictMode console warnings.
        ws.addEventListener(
          'open',
          () => {
            ws.close(1000, 'Cleanup');
          },
          { once: true },
        );
      } else if (ws.readyState === WebSocket.OPEN) {
        ws.close(1000, 'Cleanup');
      }
    };

    const startHttpFallbackPolling = () => {
      if (fallbackPollTimer || cancelled) return;
      fallbackPollTimer = setInterval(() => {
        if (cancelled) return;
        void syncSnapshot().catch(() => {
          // Keep OFFLINE state until connectivity resumes.
        });
      }, httpFallbackIntervalMs);
    };

    const stopHttpFallbackPolling = () => {
      if (fallbackPollTimer) {
        clearInterval(fallbackPollTimer);
        fallbackPollTimer = null;
      }
    };

    const recoverSequenceGap = async () => {
      if (recoveringRef.current || cancelled) return;
      recoveringRef.current = true;
      try {
        await syncSnapshot(lastSeqRef.current);
      } catch {
        // Ignore transient recovery failure; next event or fallback poll will retry.
      } finally {
        recoveringRef.current = false;
      }
    };

    const connectWebSocket = () => {
      if (cancelled) return;
      if (typeof WebSocket === 'undefined') {
        setConnectionStatus('OFFLINE');
        startHttpFallbackPolling();
        return;
      }

      const url = buildMatchWebSocketUrl(matchId, lastSeqRef.current, wsBaseUrl);
      const ws = new WebSocket(url);
      activeSocket = ws;

      ws.onopen = () => {
        if (cancelled || activeSocket !== ws) return;
        reconnectAttempts = 0;
        stopHttpFallbackPolling();
        setConnectionStatus('LIVE');
        const authToken = getStoredAuthToken();
        if (authToken) {
          ws.send(JSON.stringify({ type: 'auth', token: authToken }));
        }
      };

      ws.onmessage = (event) => {
        if (cancelled || activeSocket !== ws) return;
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(String(event.data));
        } catch {
          return;
        }

        const parsedEvent = wsServerEventSchema.safeParse(parsedJson);
        if (!parsedEvent.success) return;

        if (parsedEvent.data.type !== 'ball') {
          if (parsedEvent.data.type === 'achievement:unlocked') {
            useDemoStore
              .getState()
              .notify(`Achievement unlocked: ${parsedEvent.data.achievement.name}`);
          } else if (parsedEvent.data.type === 'level:up') {
            useDemoStore
              .getState()
              .notify(
                `Level up! Reached Level ${parsedEvent.data.newLevel} (${parsedEvent.data.title})`,
              );
          }
          emitMatchDomainEvent(matchId, parsedEvent.data);
          return;
        }

        const { seq, ball } = parsedEvent.data;

        // Ignore duplicate or already-processed sequence numbers.
        if (seq <= lastSeqRef.current) {
          return;
        }

        // Detect sequence gaps and recover missing balls via HTTP.
        if (lastSeqRef.current > 0 && seq > lastSeqRef.current + 1) {
          void recoverSequenceGap();
          return;
        }

        lastSeqRef.current = seq;
        setLastSeq(seq);
        setBalls((prev) => mergeCycleBalls(prev, [ball], ball.simulationCycle));

        let shouldRefreshSnapshot = false;
        setMatch((prev) => {
          if (!prev) {
            shouldRefreshSnapshot = true;
            return prev;
          }
          const applied = applyBallToMatchDetail(prev, ball);
          shouldRefreshSnapshot = applied.needsSnapshotRefresh;
          return applied.next;
        });

        if (shouldRefreshSnapshot) {
          void matchesApi
            .getMatch(matchId)
            .then((detail) => {
              if (!cancelled) {
                setMatch(detail.match);
              }
            })
            .catch(() => undefined);
        }
      };

      ws.onerror = () => {
        // Error is followed by close; reconnect scheduling happens in onclose.
      };

      ws.onclose = () => {
        if (cancelled || activeSocket !== ws) return;
        activeSocket = null;

        if (reconnectAttempts >= maxReconnectAttempts) {
          setConnectionStatus('OFFLINE');
          startHttpFallbackPolling();
          return;
        }

        reconnectAttempts += 1;
        setConnectionStatus('RECONNECTING');
        startHttpFallbackPolling();
        const delayMs = computeWsReconnectDelayMs(
          reconnectAttempts,
          baseReconnectDelayMs,
          maxReconnectDelayMs,
        );
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectWebSocket();
        }, delayMs);
      };
    };

    void (async () => {
      try {
        await syncSnapshot(0);
        if (!cancelled) {
          connectWebSocket();
        }
      } catch (err) {
        if (cancelled) return;
        const normalizedError =
          err instanceof Error ? err : new Error('Failed to load live match');
        setError(normalizedError);
        setIsLoading(false);

        const isNotFound = err instanceof ApiError && err.status === 404;
        if (!isNotFound) {
          setConnectionStatus('OFFLINE');
          startHttpFallbackPolling();
          // Also retry initial WebSocket/snapshot cleanly after backoff
          reconnectAttempts = 1;
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (!cancelled) {
              void syncSnapshot(0)
                .then(() => {
                  if (!cancelled) connectWebSocket();
                })
                .catch(() => undefined);
            }
          }, computeWsReconnectDelayMs(1, baseReconnectDelayMs, maxReconnectDelayMs));
        } else {
          setConnectionStatus('OFFLINE');
        }
      }
    })();

    return () => {
      cancelled = true;
      clearTimers();
      closeSocketSafely(activeSocket);
      activeSocket = null;
    };
  }, [
    enabled,
    matchId,
    wsBaseUrl,
    maxReconnectAttempts,
    baseReconnectDelayMs,
    maxReconnectDelayMs,
    httpFallbackIntervalMs,
    sessionEpoch,
    syncSnapshot,
  ]);

  return {
    match,
    balls,
    connectionStatus,
    isLoading,
    error,
    lastSeq,
    retry,
  };
}
