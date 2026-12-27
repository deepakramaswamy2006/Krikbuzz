import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { UserProfile } from '@krikbuzz/shared';
import { Avatar, Badge, Button, EmptyState, SectionHeading } from '../components/ui/primitives';
import {
  XPProgress,
  FanDNA,
  AchievementList,
  useMyProgression,
} from '../components/gamification/ArenaComponents';
import { authApi } from '../lib/api';
import { useAuthStore } from '../store/authStore';
import { useDemoStore } from '../store/demoStore';

function isUserProfile(user: unknown): user is UserProfile {
  return Boolean(user && typeof user === 'object' && 'xp' in user && 'level' in user);
}

export default function Profile() {
  const token = useAuthStore((s) => s.token);
  const storeUser = useAuthStore((s) => s.user);
  const setProfile = useAuthStore((s) => s.setProfile);
  const clearSession = useAuthStore((s) => s.clearSession);
  const notify = useDemoStore((s) => s.notify);
  const navigate = useNavigate();
  const [tab, setTab] = useState('Overview');

  const profileQuery = useQuery({
    queryKey: ['users', 'me', token],
    queryFn: () => authApi.getMe(),
    enabled: Boolean(token),
    staleTime: 30_000,
  });

  const progQuery = useMyProgression();

  useEffect(() => {
    if (profileQuery.data?.user) {
      setProfile(profileQuery.data.user);
    }
  }, [profileQuery.data, setProfile]);

  const activeUser = profileQuery.data?.user ?? storeUser;
  const profileUser = isUserProfile(activeUser) ? activeUser : null;
  const displayName = activeUser?.name ?? 'Fan';
  const email = activeUser?.email ?? '';
  const role = activeUser?.role ?? 'fan';
  const progression = progQuery.data?.progression;
  const xp = progression?.xp ?? profileUser?.xp ?? 0;
  const level = progression?.level ?? profileUser?.level ?? 1;
  const levelTitle = progression?.title ?? 'Rookie';
  const dna = progQuery.data?.fanDna;
  const history = progQuery.data?.predictionHistory ?? [];
  const favouriteTeam = profileUser?.favouriteTeam ?? 'No favourite team set';

  function handleLogout() {
    clearSession();
    notify('Signed out.');
    navigate('/login', { replace: true });
  }

  return (
    <div className="container page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">FAN ACCOUNT</p>
          <h1>My Profile</h1>
        </div>
        <div className="inline-actions" style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
          <Badge tone={role === 'admin' ? 'gold' : 'live'}>
            {role === 'admin' ? 'ADMIN ACCOUNT' : 'VERIFIED FAN'}
          </Badge>
          <Button variant="secondary" size="small" onClick={handleLogout}>
            Sign out
          </Button>
        </div>
      </div>
      <section className="profile-banner">
        <Avatar initials={displayName.slice(0, 2).toUpperCase()} />
        <div>
          <h2>{displayName}</h2>
          <p>
            {email} · {levelTitle} (Level {level}) · {xp} XP
          </p>
        </div>
        <span className="badge badge-muted">{favouriteTeam}</span>
      </section>
      <div className="segmented profile-tabs">
        {['Overview', 'History', 'Achievements'].map((t) => (
          <button
            className={tab === t ? 'active' : ''}
            aria-pressed={tab === t}
            onClick={() => setTab(t)}
            key={t}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === 'Overview' ? (
        <div className="arena-grid">
          <div className="stack">
            <XPProgress />
            <section className="panel">
              <SectionHeading title="Prediction & progression stats" />
              <div className="stat-grid">
                <div>
                  <strong>{xp}</strong>
                  <small>Account XP</small>
                </div>
                <div>
                  <strong>{dna ? `${dna.accuracyPercent}%` : '—'}</strong>
                  <small>Accuracy</small>
                </div>
                <div>
                  <strong>{dna?.bestStreak ?? 0}</strong>
                  <small>Best streak</small>
                </div>
              </div>
            </section>
          </div>
          <FanDNA />
        </div>
      ) : tab === 'History' ? (
        <section className="panel">
          <h2>Prediction history</h2>
          {progQuery.isPending ? (
            <p className="muted">Loading history…</p>
          ) : history.length === 0 ? (
            <EmptyState>No predictions submitted yet.</EmptyState>
          ) : (
            history.map((item) => (
              <div className="history-row" key={item.id}>
                <span>
                  {item.matchId} · Cycle {item.simulationCycle} · Inn {item.innings} Over{' '}
                  {item.over + 1} ({item.bucket})
                </span>
                <b>
                  {item.status === 'SETTLED'
                    ? `${item.actualRuns} runs · +${item.pointsAwarded ?? 0} pts`
                    : item.status}
                </b>
              </div>
            ))
          )}
          <Link className="text-link" to="/match/demo" style={{ marginTop: '12px', display: 'inline-flex' }}>
            Open live match
          </Link>
        </section>
      ) : (
        <AchievementList />
      )}
      <p className="muted">
        Account identity, XP, Fan DNA, achievements, and prediction history are persisted in MongoDB ·{' '}
        <Link className="text-link" to="/rooms">
          My rivalry rooms
        </Link>
      </p>
    </div>
  );
}
