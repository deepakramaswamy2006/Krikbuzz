import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Clock3, Lock, Sparkles, Target } from 'lucide-react';
import { motion } from 'motion/react';
import type { BallEvent, MatchDetail, PredictionBucket } from '@krikbuzz/shared';
import { subscribeMatchEvents } from '../../hooks/useLiveMatch';
import { ApiError, predictionsApi } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';
import { useDemoStore } from '../../store/demoStore';
import { Badge, Button } from '../ui/primitives';

const BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'];

export function computeTargetOver(
  match: MatchDetail | null,
  balls: BallEvent[],
): {
  predictable: { innings: 1 | 2; over: number } | null;
  activeLocked: { innings: 1 | 2; over: number };
} {
  if (!match) {
    return {
      predictable: null,
      activeLocked: { innings: 1, over: 0 },
    };
  }

  if (match.status === 'COMPLETE') {
    const lastInnings: 1 | 2 = match.currentInnings;
    const lastOver = Math.max(0, Math.min(match.maxOvers - 1, Math.floor(Math.max(0, match.legalBalls - 1) / 6)));
    return {
      predictable: null,
      activeLocked: { innings: lastInnings, over: lastOver },
    };
  }

  if (match.status === 'INNINGS_BREAK') {
    const lastOver = Math.max(0, Math.min(match.maxOvers - 1, Math.floor(Math.max(0, match.legalBalls - 1) / 6)));
    return {
      predictable: { innings: 2, over: 0 },
      activeLocked: { innings: 1, over: lastOver },
    };
  }

  const currentOver = Math.min(match.maxOvers - 1, Math.floor(match.legalBalls / 6));
  const currentOverHasBall =
    match.legalBalls % 6 > 0 ||
    balls.some(
      (b) =>
        b.simulationCycle === match.simulationCycle &&
        b.innings === match.currentInnings &&
        b.over === currentOver,
    );

  const nextOver = currentOverHasBall ? currentOver + 1 : currentOver;

  return {
    predictable:
      nextOver < match.maxOvers
        ? { innings: match.currentInnings, over: nextOver }
        : null,
    activeLocked: {
      innings: match.currentInnings,
      over: currentOver,
    },
  };
}

export function PredictionPanel({
  match,
  balls = [],
}: {
  match?: MatchDetail | null;
  balls?: BallEvent[];
}) {
  const [selected, setSelected] = useState<PredictionBucket | null>(null);
  const [submitError, setSubmitError] = useState('');
  const location = useLocation();
  const queryClient = useQueryClient();
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const notify = useDemoStore((s) => s.notify);

  const matchId = match?.matchId ?? 'demo';
  const { predictable } = computeTargetOver(match ?? null, balls);

  useEffect(() => {
    setSelected(null);
    setSubmitError('');
  }, [match?.simulationCycle, predictable?.innings, predictable?.over]);

  useEffect(() => {
    return subscribeMatchEvents(matchId, (event) => {
      if (event.type === 'prediction:locked' || event.type === 'prediction:settled') {
        void queryClient.invalidateQueries({ queryKey: ['predictions', 'me', matchId] });
        void queryClient.invalidateQueries({ queryKey: ['predictions', 'crowd', matchId] });
      }
      if (event.type === 'crowd:updated') {
        void queryClient.invalidateQueries({ queryKey: ['predictions', 'crowd', matchId] });
      }
    });
  }, [matchId, queryClient]);

  const myPredictionsQuery = useQuery({
    queryKey: ['predictions', 'me', matchId, match?.simulationCycle],
    queryFn: () => predictionsApi.getMyPredictions(matchId, match?.simulationCycle),
    enabled: Boolean(token && user && match),
    staleTime: 10_000,
  });

  const submitMutation = useMutation({
    mutationFn: (bucket: PredictionBucket) => {
      if (!predictable) throw new Error('No upcoming over available.');
      return predictionsApi.submitPrediction(matchId, {
        innings: predictable.innings,
        over: predictable.over,
        bucket,
      });
    },
    onSuccess: (data) => {
      setSubmitError('');
      setSelected(null);
      notify(`Call confirmed for Over ${data.prediction.over + 1} · ${data.prediction.bucket}`);
      void queryClient.invalidateQueries({ queryKey: ['predictions', 'me', matchId] });
      void queryClient.invalidateQueries({ queryKey: ['predictions', 'crowd', matchId] });
      void queryClient.invalidateQueries({ queryKey: ['leaderboard', matchId] });
    },
    onError: (error) => {
      setSubmitError(
        error instanceof ApiError
          ? error.message
          : 'Unable to submit prediction right now.',
      );
    },
  });

  const myPredictions = myPredictionsQuery.data?.predictions ?? [];
  const existingForTarget = predictable
    ? myPredictions.find(
        (p) => p.innings === predictable.innings && p.over === predictable.over,
      )
    : undefined;
  const latestSettled = [...myPredictions]
    .reverse()
    .find((p) => p.status === 'SETTLED');

  const isAuthenticated = Boolean(token && user);

  return (
    <section className="panel prediction-panel">
      <div className="panel-title">
        <span className="icon-box">
          <Target size={20} />
        </span>
        <div>
          <p className="eyebrow">PLAY THE NEXT OVER</p>
          <h2>Make your call</h2>
        </div>
      </div>

      {!match ? (
        <p className="muted">Waiting for live match state…</p>
      ) : !predictable ? (
        <p className="muted">
          {match.status === 'COMPLETE'
            ? 'Cycle complete — predictions reopen when the next cycle begins.'
            : 'Final over of the innings is already underway.'}
        </p>
      ) : (
        <>
          <p className="muted">
            How many runs will Innings {predictable.innings}, Over {predictable.over + 1} produce?
          </p>
          <div className="countdown">
            <Clock3 size={15} />
            <span>
              {existingForTarget
                ? `Over ${predictable.over + 1} · ${existingForTarget.status}`
                : `Open until Over ${predictable.over + 1} starts`}
            </span>
          </div>
          <div className="bucket-grid">
            {BUCKETS.map((bucket) => {
              const active = (existingForTarget?.bucket ?? selected) === bucket;
              return (
                <button
                  key={bucket}
                  type="button"
                  className={`bucket ${active ? 'selected' : ''}`}
                  disabled={!isAuthenticated || Boolean(existingForTarget) || submitMutation.isPending}
                  aria-pressed={active}
                  onClick={() => {
                    setSubmitError('');
                    setSelected(bucket);
                  }}
                >
                  {bucket}
                </button>
              );
            })}
          </div>

          {!isAuthenticated ? (
            <Link
              className="button button-secondary"
              to="/login"
              state={{ from: location.pathname }}
            >
              Sign in to submit predictions
            </Link>
          ) : existingForTarget ? (
            <motion.p className="success-text" initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }}>
              <Check size={16} /> Call confirmed · Over {existingForTarget.over + 1} ({existingForTarget.bucket})
            </motion.p>
          ) : (
            <Button
              type="button"
              disabled={!selected || submitMutation.isPending}
              onClick={() => selected && submitMutation.mutate(selected)}
            >
              {submitMutation.isPending
                ? 'Submitting call…'
                : `Lock in Over ${predictable.over + 1}`}
            </Button>
          )}
        </>
      )}

      {submitError && (
        <p className="error-text" role="alert" style={{ marginTop: '10px' }}>
          {submitError}
        </p>
      )}

      {latestSettled && (
        <div className="history-row" style={{ marginTop: '12px' }}>
          <span>
            Last settled · Inn {latestSettled.innings} Over {latestSettled.over + 1} (called{' '}
            {latestSettled.bucket})
          </span>
          <b>
            {latestSettled.actualRuns} runs · +{latestSettled.pointsAwarded ?? 0} pts
          </b>
        </div>
      )}

      <small className="muted">Exact bucket = 10 pts · Adjacent = 3 pts · Separate from Fan XP.</small>
    </section>
  );
}

export function CrowdPulse({
  match,
  balls = [],
}: {
  match?: MatchDetail | null;
  balls?: BallEvent[];
}) {
  const matchId = match?.matchId ?? 'demo';
  const { activeLocked } = computeTargetOver(match ?? null, balls);

  const crowdQuery = useQuery({
    queryKey: [
      'predictions',
      'crowd',
      matchId,
      match?.simulationCycle,
      activeLocked.innings,
      activeLocked.over,
    ],
    queryFn: () =>
      predictionsApi.getCrowdPulse(matchId, activeLocked.innings, activeLocked.over),
    enabled: Boolean(match),
    staleTime: 5_000,
  });

  const crowd = crowdQuery.data;

  return (
    <section className="panel">
      <div className="panel-title">
        <Target size={20} />
        <h2>Crowd Pulse</h2>
      </div>
      {!match || crowdQuery.isPending ? (
        <p className="muted">Loading crowd calls…</p>
      ) : crowdQuery.isError || !crowd ? (
        <p className="muted">Unable to load crowd pulse right now.</p>
      ) : !crowd.locked ? (
        <div>
          <div className="countdown">
            <Lock size={15} />
            <span>
              Hidden until Innings {crowd.innings}, Over {crowd.over + 1} starts
            </span>
          </div>
          <p className="muted">
            {crowd.totalPredictions} fan prediction{crowd.totalPredictions === 1 ? '' : 's'} recorded so far.
          </p>
        </div>
      ) : (
        <>
          <p className="muted">
            Innings {crowd.innings}, Over {crowd.over + 1} · {crowd.totalPredictions} fan call
            {crowd.totalPredictions === 1 ? '' : 's'}
          </p>
          {BUCKETS.map((label) => {
            const pct = crowd.percentages?.[label] ?? 0;
            return (
              <div className="distribution" key={label}>
                <span>{label}</span>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <b>{pct}%</b>
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}

export function CrowdVsAI({
  match,
  balls = [],
}: {
  match?: MatchDetail | null;
  balls?: BallEvent[];
}) {
  const matchId = match?.matchId ?? 'demo';
  const { activeLocked } = computeTargetOver(match ?? null, balls);

  const crowdQuery = useQuery({
    queryKey: [
      'predictions',
      'crowd',
      matchId,
      match?.simulationCycle,
      activeLocked.innings,
      activeLocked.over,
    ],
    queryFn: () =>
      predictionsApi.getCrowdPulse(matchId, activeLocked.innings, activeLocked.over),
    enabled: Boolean(match),
    staleTime: 5_000,
  });

  const crowd = crowdQuery.data;
  const ai = crowd?.locked ? crowd.aiPrediction : null;

  let crowdTopBucket: string = '—';
  if (crowd?.locked && crowd.buckets && crowd.totalPredictions > 0) {
    crowdTopBucket = BUCKETS.reduce((best, curr) =>
      crowd.buckets![curr] > crowd.buckets![best] ? curr : best,
    );
  }

  return (
    <section className="panel ai-panel">
      <div className="panel-title">
        <Sparkles size={19} />
        <h2>Crowd vs AI</h2>
      </div>
      {!match || crowdQuery.isPending ? (
        <p className="muted">Loading Crowd vs AI comparison…</p>
      ) : !crowd?.locked || !ai ? (
        <div>
          <Badge tone="ai">REVEALS AT LOCK</Badge>
          <p className="muted" style={{ marginTop: '10px' }}>
            Statistical AI call for Over {activeLocked.over + 1} unlocks when the over begins.
          </p>
        </div>
      ) : (
        <>
          <div className="compare">
            <div>
              <small>Crowd</small>
              <strong>{crowdTopBucket}</strong>
            </div>
            <span>VS</span>
            <div>
              <small>Statistical AI</small>
              <strong>{ai.bucket}</strong>
            </div>
          </div>
          <p className="muted">{ai.reasoning}</p>
          <div className="history-row">
            <span>Over {crowd.over + 1} outcome</span>
            <b>
              {ai.actualRuns !== null && ai.actualBucket
                ? `${ai.actualRuns} runs (${ai.actualBucket})`
                : 'In progress'}
            </b>
          </div>
        </>
      )}
    </section>
  );
}
