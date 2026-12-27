import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Award, Crown, Dna, Flame, Lock } from 'lucide-react';
import { motion } from 'motion/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { subscribeMatchEvents } from '../../hooks/useLiveMatch';
import { authApi, predictionsApi } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';
import { Avatar, Button, EmptyState } from '../ui/primitives';

export function useMyProgression() {
  const token = useAuthStore((s) => s.token);
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();

  useEffect(() => {
    return subscribeMatchEvents('demo', (event) => {
      if (
        event.type === 'xp:updated' ||
        event.type === 'level:up' ||
        event.type === 'achievement:unlocked' ||
        event.type === 'fan-dna:updated'
      ) {
        void queryClient.invalidateQueries({ queryKey: ['users', 'me', 'progression'] });
        void queryClient.invalidateQueries({ queryKey: ['users', 'me'] });
      }
    });
  }, [queryClient]);

  return useQuery({
    queryKey: ['users', 'me', 'progression', userId],
    queryFn: () => authApi.getMyProgression(),
    enabled: Boolean(token && userId),
    staleTime: 10_000,
  });
}

export function XPProgress() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const progQuery = useMyProgression();
  const progress = progQuery.data?.progression;

  if (!token || !user) {
    return (
      <section className="panel xp-panel">
        <div className="panel-title">
          <span className="icon-box">
            <Flame size={20} />
          </span>
          <div>
            <p className="eyebrow">FAN LEVEL</p>
            <h2>Rookie</h2>
          </div>
        </div>
        <div className="split">
          <b>Level 1</b>
          <span className="muted">0 / 50 XP</span>
        </div>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: '0%' }} />
        </div>
        <small className="muted">
          <Link className="text-link" to="/login">
            Sign in
          </Link>{' '}
          to earn persistent XP from predictions and daily check-ins.
        </small>
      </section>
    );
  }

  const level = progress?.level ?? 1;
  const title = progress?.title ?? 'Rookie';
  const xp = progress?.xp ?? 0;
  const nextMin = progress?.nextLevelMinXp;
  const pct = progress?.progressPercent ?? 0;

  return (
    <section className="panel xp-panel">
      <div className="panel-title">
        <span className="icon-box">
          <Flame size={20} />
        </span>
        <div>
          <p className="eyebrow">FAN LEVEL</p>
          <h2>{title}</h2>
        </div>
      </div>
      <div className="split">
        <b>Level {level}</b>
        <span className="muted">
          {nextMin !== null && nextMin !== undefined ? `${xp} / ${nextMin} XP` : `${xp} XP (Max)`}
        </span>
      </div>
      <div className="progress-track">
        <motion.div
          className="progress-fill"
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.35 }}
        />
      </div>
      <small className="muted">
        {progress?.xpToNextLevel
          ? `${progress.xpToNextLevel} XP to next level · separate from leaderboard points`
          : 'Maximum Fan Level reached · separate from leaderboard points'}
      </small>
    </section>
  );
}

export function FanDNA() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const progQuery = useMyProgression();
  const dna = progQuery.data?.fanDna;

  return (
    <section className="panel ai-panel">
      <div className="panel-title">
        <span className="icon-box violet">
          <Dna size={21} />
        </span>
        <div>
          <p className="eyebrow">FAN DNA</p>
          <h2>{dna?.identity ?? 'Rookie'}</h2>
        </div>
      </div>
      {!token || !user ? (
        <p className="muted">
          <Link className="text-link" to="/login">
            Sign in
          </Link>{' '}
          and complete 3 settled predictions to reveal your Fan DNA classification.
        </p>
      ) : progQuery.isPending ? (
        <p className="muted">Analyzing prediction history…</p>
      ) : !dna ? (
        <p className="muted">Unable to load Fan DNA right now.</p>
      ) : (
        <>
          <p className="muted">{dna.explanation}</p>
          <div className="stat-grid" style={{ marginTop: '14px' }}>
            <div>
              <strong>{dna.accuracyPercent}%</strong>
              <small>Accuracy</small>
            </div>
            <div>
              <strong>{dna.exactRatePercent}%</strong>
              <small>Exact rate</small>
            </div>
            <div>
              <strong>{dna.bestStreak}</strong>
              <small>Best streak</small>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

export function AchievementList() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const progQuery = useMyProgression();
  const achievements = progQuery.data?.achievements ?? [];

  if (!token || !user) {
    return (
      <EmptyState>
        <Link className="text-link" to="/login">
          Sign in
        </Link>{' '}
        to view and unlock persistent achievements.
      </EmptyState>
    );
  }

  if (progQuery.isPending) {
    return <p className="muted">Loading achievements…</p>;
  }

  return (
    <div className="achievement-grid">
      {achievements.map((a) => (
        <div className={`achievement ${a.unlocked ? '' : 'unearned'}`} key={a.code}>
          <span className="award-icon">
            {a.unlocked ? <Award size={24} /> : <Lock size={22} />}
          </span>
          <div>
            <b>{a.name}</b>
            <small>{a.description}</small>
            <span className="meta">
              {a.unlocked && a.unlockedAt
                ? `Unlocked · ${new Date(a.unlockedAt).toLocaleDateString()}`
                : 'Locked'}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function Leaderboard({ matchId = 'demo' }: { matchId?: string }) {
  const [page, setPage] = useState(1);
  const limit = 8;
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id);

  useEffect(() => {
    return subscribeMatchEvents(matchId, (event) => {
      if (event.type === 'leaderboard:updated' || event.type === 'prediction:settled') {
        void queryClient.invalidateQueries({ queryKey: ['leaderboard', matchId] });
      }
    });
  }, [matchId, queryClient]);

  const leaderboardQuery = useQuery({
    queryKey: ['leaderboard', matchId, page, limit, userId ?? 'anon'],
    queryFn: () => predictionsApi.getLeaderboard(matchId, page, limit),
    staleTime: 10_000,
    retry: 1,
  });

  const data = leaderboardQuery.data;
  const totalPages = data ? Math.max(1, Math.ceil(data.totalUsers / data.limit)) : 1;

  return (
    <section className="panel">
      <div className="split">
        <div className="panel-title">
          <Crown size={20} />
          <h2>Leaderboard</h2>
        </div>
        {data && data.totalUsers > 0 && (
          <small className="muted">
            {data.totalUsers} fan{data.totalUsers === 1 ? '' : 's'}
          </small>
        )}
      </div>

      {leaderboardQuery.isPending ? (
        <p className="muted">Loading live standings…</p>
      ) : leaderboardQuery.isError ? (
        <div>
          <p className="error-text" role="alert">
            Unable to load leaderboard.
          </p>
          <Button variant="secondary" size="small" onClick={() => void leaderboardQuery.refetch()}>
            Retry
          </Button>
        </div>
      ) : !data || data.entries.length === 0 ? (
        <EmptyState>No predictions submitted yet. Make a call to enter the standings!</EmptyState>
      ) : (
        <>
          <div className="leader-list">
            {data.entries.map((entry) => {
              const accuracy =
                entry.totalPredictions > 0
                  ? Math.round((entry.correctPredictions / entry.totalPredictions) * 100)
                  : 0;
              return (
                <motion.div
                  layout
                  key={entry.userId}
                  className={`leader-row ${entry.isCurrentUser ? 'current' : ''}`}
                >
                  <span className="rank">{entry.rank}</span>
                  <Avatar initials={entry.displayName.slice(0, 2).toUpperCase()} tone="mint" />
                  <div>
                    <b>
                      {entry.displayName}
                      {entry.isCurrentUser ? ' (You)' : ''}
                    </b>
                    <small>
                      {entry.correctPredictions}/{entry.totalPredictions} exact · {accuracy}%
                    </small>
                  </div>
                  <strong>
                    {entry.totalPoints} <small>pts</small>
                  </strong>
                </motion.div>
              );
            })}
          </div>

          {data.currentUserEntry &&
            !data.entries.some((e) => e.userId === data.currentUserEntry?.userId) && (
              <div className="leader-row current" style={{ marginBottom: '10px' }}>
                <span className="rank">{data.currentUserEntry.rank}</span>
                <Avatar
                  initials={data.currentUserEntry.displayName.slice(0, 2).toUpperCase()}
                  tone="mint"
                />
                <div>
                  <b>{data.currentUserEntry.displayName} (You)</b>
                  <small>
                    {data.currentUserEntry.correctPredictions}/
                    {data.currentUserEntry.totalPredictions} exact
                  </small>
                </div>
                <strong>
                  {data.currentUserEntry.totalPoints} <small>pts</small>
                </strong>
              </div>
            )}

          {totalPages > 1 && (
            <div className="split" style={{ marginBottom: '8px' }}>
              <Button
                variant="secondary"
                size="small"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <small className="muted">
                Page {page} of {totalPages}
              </small>
              <Button
                variant="secondary"
                size="small"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </Button>
            </div>
          )}
        </>
      )}

      <small className="muted">Live prediction points · Fan XP is tracked separately.</small>
    </section>
  );
}
