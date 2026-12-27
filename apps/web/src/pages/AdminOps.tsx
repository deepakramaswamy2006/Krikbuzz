import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Cpu,
  Database,
  Pause,
  Play,
  Radio,
  RefreshCw,
  ShieldCheck,
  StepForward,
} from 'lucide-react';
import type { AdminMatchStatus } from '@krikbuzz/shared';
import { adminApi, ApiError } from '../lib/api';
import { useDemoStore } from '../store/demoStore';
import { Badge, Button } from '../components/ui/primitives';

type ConfirmAction = 'pause' | 'step' | null;

function formatEventTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export default function AdminOps() {
  const matchId = 'demo';
  const queryClient = useQueryClient();
  const notify = useDemoStore((s) => s.notify);
  const [confirming, setConfirming] = useState<ConfirmAction>(null);
  const [actionError, setActionError] = useState('');

  const statusQuery = useQuery({
    queryKey: ['admin-match-status', matchId],
    queryFn: () => adminApi.getMatchStatus(matchId),
    refetchInterval: 2500,
    retry: false,
  });

  function updateCachedStatus(nextStatus: AdminMatchStatus) {
    queryClient.setQueryData(['admin-match-status', matchId], nextStatus);
  }

  const startMutation = useMutation({
    mutationFn: () => adminApi.startSimulation(matchId),
    onSuccess: (res) => {
      setActionError('');
      setConfirming(null);
      updateCachedStatus(res.status);
      notify('Simulator started.');
    },
    onError: (err) => {
      setConfirming(null);
      setActionError(err instanceof ApiError ? err.message : 'Unable to start simulator.');
    },
  });

  const pauseMutation = useMutation({
    mutationFn: () => adminApi.pauseSimulation(matchId),
    onSuccess: (res) => {
      setActionError('');
      setConfirming(null);
      updateCachedStatus(res.status);
      notify(res.changed ? 'Simulator paused.' : 'Simulator is already paused.');
    },
    onError: (err) => {
      setConfirming(null);
      setActionError(err instanceof ApiError ? err.message : 'Unable to pause simulator.');
    },
  });

  const resumeMutation = useMutation({
    mutationFn: () => adminApi.resumeSimulation(matchId),
    onSuccess: (res) => {
      setActionError('');
      setConfirming(null);
      updateCachedStatus(res.status);
      notify(res.changed ? 'Simulator resumed.' : 'Simulator is already running.');
    },
    onError: (err) => {
      setConfirming(null);
      setActionError(err instanceof ApiError ? err.message : 'Unable to resume simulator.');
    },
  });

  const stepMutation = useMutation({
    mutationFn: () => adminApi.simulateStep(matchId),
    onSuccess: (res) => {
      setActionError('');
      setConfirming(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-match-status', matchId] });
      notify(
        res.ball
          ? `Simulated delivery #${res.ball.seq} (${res.match.runs}/${res.match.wickets}).`
          : `Simulated step (${res.match.status}).`,
      );
    },
    onError: (err) => {
      setConfirming(null);
      setActionError(err instanceof ApiError ? err.message : 'Unable to simulate step.');
    },
  });

  const anyPending =
    startMutation.isPending ||
    pauseMutation.isPending ||
    resumeMutation.isPending ||
    stepMutation.isPending;

  const status = statusQuery.data;

  const simTone =
    status?.simulatorState === 'RUNNING'
      ? 'live'
      : status?.simulatorState === 'PAUSED'
        ? 'gold'
        : 'muted';

  return (
    <div className="container page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">OPERATIONS CONSOLE</p>
          <h1>Admin Match Operations</h1>
          <p className="muted">
            Monitor live simulator health, infrastructure telemetry, and authorized match controls.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          {status && <Badge tone={simTone}>{status.simulatorState}</Badge>}
          <Badge tone="gold">
            <ShieldCheck size={13} /> ADMIN ONLY
          </Badge>
          <Button
            variant="secondary"
            size="small"
            onClick={() => void statusQuery.refetch()}
            disabled={statusQuery.isFetching}
          >
            <RefreshCw size={14} /> Refresh
          </Button>
        </div>
      </div>

      {statusQuery.isPending ? (
        <section className="panel loading" role="status">
          Loading match operations telemetry…
        </section>
      ) : statusQuery.isError ? (
        <section className="panel" role="alert">
          <h2>Unable to load admin status</h2>
          <p className="form-error">
            {statusQuery.error instanceof ApiError
              ? statusQuery.error.message
              : 'Failed to reach admin match operations API.'}
          </p>
          <Button variant="secondary" size="small" onClick={() => void statusQuery.refetch()}>
            Retry
          </Button>
        </section>
      ) : !status ? null : (
        <div className="arena-grid">
          <div className="stack">
            <section className="panel">
              <div className="panel-title">
                <Activity size={20} />
                <h2>Match & Simulator State</h2>
              </div>
              <div className="history-row">
                <span>Match</span>
                <b>
                  {status.title} ({status.matchId})
                </b>
              </div>
              <div className="history-row">
                <span>Match status</span>
                <b>{status.matchStatus}</b>
              </div>
              <div className="history-row">
                <span>Current innings</span>
                <b>Innings {status.currentInnings}</b>
              </div>
              <div className="history-row">
                <span>Score & overs</span>
                <b>
                  {status.runs}/{status.wickets} ({status.overs} ov · CRR{' '}
                  {status.runRate.toFixed(2)})
                </b>
              </div>
              {status.target !== null && (
                <div className="history-row">
                  <span>Target</span>
                  <b>{status.target}</b>
                </div>
              )}
              <div className="history-row">
                <span>Simulation cycle</span>
                <b>#{status.simulationCycle}</b>
              </div>
              <div className="history-row">
                <span>Latest sequence</span>
                <b>Seq #{status.lastSeq}</b>
              </div>
              <div className="history-row">
                <span>Simulator state</span>
                <b>
                  {status.simulatorState} ({status.internalSimulatorState} · {status.intervalMs}ms)
                </b>
              </div>
              <div style={{ marginTop: '12px' }}>
                <Link className="text-link" to={`/match/${status.matchId}`}>
                  Open Live Stadium
                </Link>
              </div>
            </section>

            <section className="panel">
              <div className="panel-title">
                <Play size={20} />
                <h2>Simulation Controls</h2>
              </div>
              <p className="muted">
                All actions persist deliveries atomically in MongoDB without resetting match
                history or sequence numbers.
              </p>

              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '12px' }}>
                <Button
                  type="button"
                  disabled={anyPending || status.simulatorState !== 'STOPPED'}
                  onClick={() => startMutation.mutate()}
                >
                  <Play size={15} /> Start
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  disabled={
                    anyPending ||
                    status.simulatorState !== 'RUNNING' ||
                    status.leadershipState === 'FOLLOWER'
                  }
                  onClick={() => setConfirming('pause')}
                >
                  <Pause size={15} /> Pause
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  disabled={
                    anyPending ||
                    status.simulatorState !== 'PAUSED' ||
                    status.leadershipState === 'FOLLOWER'
                  }
                  onClick={() => resumeMutation.mutate()}
                >
                  <Play size={15} /> Resume
                </Button>

                <Button
                  type="button"
                  variant="ai"
                  disabled={
                    anyPending ||
                    !status.mongoConnected ||
                    status.inFlight ||
                    status.canSimulateLocally === false
                  }
                  onClick={() => setConfirming('step')}
                >
                  <StepForward size={15} /> Simulate one delivery
                </Button>
              </div>
              {status.canSimulateLocally === false && (
                <p className="muted" style={{ marginTop: '8px', fontSize: '0.88rem' }}>
                  Manual simulation is disabled on this node ({status.leadershipState ?? 'FOLLOWER'}
                  {status.leaseOwner ? ` · active leader: ${status.leaseOwner}` : ''}).
                </p>
              )}

              {confirming === 'pause' && (
                <div className="answer" role="region" aria-label="Confirm simulation pause">
                  <b>Confirm pause</b>
                  <p className="muted">
                    Pause scheduled deliveries for {status.matchId}? Existing score, sequence (#
                    {status.lastSeq}), and predictions remain preserved.
                  </p>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                    <Button
                      type="button"
                      size="small"
                      disabled={anyPending}
                      onClick={() => pauseMutation.mutate()}
                    >
                      Confirm pause
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="small"
                      disabled={anyPending}
                      onClick={() => setConfirming(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}

              {confirming === 'step' && (
                <div className="answer" role="region" aria-label="Confirm single simulation step">
                  <b>Confirm single delivery</b>
                  <p className="muted">
                    Persist and broadcast the next delivery after Seq #{status.lastSeq}?
                  </p>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                    <Button
                      type="button"
                      variant="ai"
                      size="small"
                      disabled={anyPending}
                      onClick={() => stepMutation.mutate()}
                    >
                      Confirm step
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="small"
                      disabled={anyPending}
                      onClick={() => setConfirming(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}

              {actionError && (
                <p className="form-error" role="alert" style={{ marginTop: '10px' }}>
                  {actionError}
                </p>
              )}
            </section>
          </div>

          <div className="stack">
            <section className="panel">
              <div className="panel-title">
                <Database size={20} />
                <h2>Infrastructure Health</h2>
              </div>
              <div className="history-row">
                <span>MongoDB connection</span>
                <Badge tone={status.mongoConnected ? 'live' : 'muted'}>
                  {status.mongoState.toUpperCase()}
                </Badge>
              </div>
              {status.redisState && (
                <div className="history-row">
                  <span>Redis / PubSub</span>
                  <Badge tone={status.redisState === 'connected' ? 'live' : 'muted'}>
                    {status.redisState.toUpperCase()} ({status.redisPubSubState ?? 'disabled'})
                  </Badge>
                </div>
              )}
              {status.leadershipState && (
                <>
                  <div className="history-row">
                    <span>Leadership role</span>
                    <Badge
                      tone={
                        status.leadershipState === 'LEADER' ||
                        status.leadershipState === 'SINGLE_INSTANCE'
                          ? 'live'
                          : 'muted'
                      }
                    >
                      {status.leadershipState}
                      {status.fencingToken ? ` · Fence #${status.fencingToken}` : ''}
                    </Badge>
                  </div>
                  {status.instanceId && (
                    <div className="history-row">
                      <span>Instance ID</span>
                      <b>{status.instanceId}</b>
                    </div>
                  )}
                  <div className="history-row">
                    <span>Lease owner</span>
                    <b>{status.leaseOwner ?? 'None'}</b>
                  </div>
                  <div className="history-row">
                    <span>Lease expiration</span>
                    <b>{status.leaseExpiresAt ? formatEventTime(status.leaseExpiresAt) : '—'}</b>
                  </div>
                  <div className="history-row">
                    <span>Last lease renewal</span>
                    <b>
                      {status.lastLeaseRenewalAt
                        ? formatEventTime(status.lastLeaseRenewalAt)
                        : '—'}
                    </b>
                  </div>
                  <div className="history-row">
                    <span>Can simulate locally</span>
                    <b>{status.canSimulateLocally ? 'YES' : 'NO'}</b>
                  </div>
                  {status.lastFailureReason && (
                    <div className="history-row">
                      <span>Last failure reason</span>
                      <b>{status.lastFailureReason}</b>
                    </div>
                  )}
                </>
              )}
              <div className="history-row">
                <span>
                  <Radio size={14} style={{ verticalAlign: 'middle', marginRight: '6px' }} />
                  WebSocket subscribers
                </span>
                <b>{status.wsSubscribers}</b>
              </div>
              <div className="history-row">
                <span>
                  <Cpu size={14} style={{ verticalAlign: 'middle', marginRight: '6px' }} />
                  AI circuit breaker
                </span>
                <b>
                  {status.aiCircuitState}
                  {status.aiCircuitReason ? ` (${status.aiCircuitReason})` : ''}
                </b>
              </div>
              {status.aiCircuitCooldownRemainingMs > 0 && (
                <div className="history-row">
                  <span>AI cooldown remaining</span>
                  <b>{Math.ceil(status.aiCircuitCooldownRemainingMs / 1000)}s</b>
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-title">
                <Activity size={20} />
                <h2>Recent Simulation Events</h2>
              </div>
              {status.recentEvents.length === 0 ? (
                <p className="muted">No simulation control events recorded yet in this process.</p>
              ) : (
                status.recentEvents.slice(0, 10).map((evt) => (
                  <div className="history-row" key={evt.id}>
                    <div>
                      <b>{evt.type.toUpperCase()}</b>
                      <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.85rem' }}>
                        {evt.detail}
                      </p>
                    </div>
                    <small className="muted">{formatEventTime(evt.timestamp)}</small>
                  </div>
                ))
              )}
            </section>

            {status.leadershipHistory && status.leadershipHistory.length > 0 && (
              <section className="panel">
                <div className="panel-title">
                  <ShieldCheck size={20} />
                  <h2>Leadership History</h2>
                </div>
                {status.leadershipHistory.slice(0, 8).map((entry) => (
                  <div className="history-row" key={entry.id}>
                    <div>
                      <b>
                        {entry.from} → {entry.to}
                        {entry.fencingToken !== null ? ` (#${entry.fencingToken})` : ''}
                      </b>
                      <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.85rem' }}>
                        {entry.reason}
                      </p>
                    </div>
                    <small className="muted">{formatEventTime(entry.timestamp)}</small>
                  </div>
                ))}
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
