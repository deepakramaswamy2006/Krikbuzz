import { Link } from 'react-router';
import { ArrowRight } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import {
  XPProgress,
  FanDNA,
  Leaderboard,
  AchievementList,
  useMyProgression,
} from '../components/gamification/ArenaComponents';
import { PredictionPanel, CrowdPulse } from '../components/predictions/PredictionPanel';
import { Badge, EmptyState, SectionHeading } from '../components/ui/primitives';
import { useLiveMatch } from '../hooks/useLiveMatch';
import { predictionsApi, roomsApi } from '../lib/api';
import { useAuthStore } from '../store/authStore';

export default function Arena() {
  const { match, balls, connectionStatus } = useLiveMatch('demo');
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const progQuery = useMyProgression();

  const myPredictionsQuery = useQuery({
    queryKey: ['predictions', 'me', 'demo', match?.simulationCycle],
    queryFn: () => predictionsApi.getMyPredictions('demo', match?.simulationCycle),
    enabled: Boolean(token && user && match),
    staleTime: 10_000,
  });

  const roomsQuery = useQuery({
    queryKey: ['rooms', 'mine', user?.id],
    queryFn: () => roomsApi.listRooms(),
    enabled: Boolean(token && user),
    staleTime: 15_000,
  });

  const predictions = myPredictionsQuery.data?.predictions ?? [];
  const rooms = roomsQuery.data?.rooms ?? [];
  const dna = progQuery.data?.fanDna;

  return (
    <div className="container page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">COMPETE & COLLECT</p>
          <h1>Fan Arena</h1>
          <p className="muted">Your place in the crowd, one call at a time.</p>
        </div>
        <Badge tone={connectionStatus === 'LIVE' ? 'live' : 'muted'}>{connectionStatus}</Badge>
      </div>
      <div className="arena-grid">
        <div className="stack">
          <Leaderboard matchId="demo" />
          <section className="panel">
            <SectionHeading title="Personal prediction stats & history" />
            {!token || !user ? (
              <p className="muted">
                <Link className="text-link" to="/login">
                  Sign in
                </Link>{' '}
                to submit predictions and track your settled calls.
              </p>
            ) : (
              <>
                {dna && (
                  <div className="stat-grid" style={{ marginBottom: '14px' }}>
                    <div>
                      <strong>{dna.totalPredictions}</strong>
                      <small>Total calls</small>
                    </div>
                    <div>
                      <strong>{dna.exactPredictions}</strong>
                      <small>Exact calls</small>
                    </div>
                    <div>
                      <strong>{dna.currentStreak}</strong>
                      <small>Current streak</small>
                    </div>
                  </div>
                )}
                {myPredictionsQuery.isPending ? (
                  <p className="muted">Loading your predictions…</p>
                ) : predictions.length === 0 ? (
                  <EmptyState>No predictions recorded in this cycle yet.</EmptyState>
                ) : (
                  [...predictions]
                    .reverse()
                    .slice(0, 8)
                    .map((p) => (
                      <div className="history-row" key={p.id}>
                        <span>
                          Inn {p.innings} · Over {p.over + 1} · {p.bucket}
                        </span>
                        <b>
                          {p.status === 'SETTLED'
                            ? `${p.actualRuns} runs · +${p.pointsAwarded ?? 0} pts`
                            : p.status}
                        </b>
                      </div>
                    ))
                )}
              </>
            )}
          </section>
        </div>
        <div className="stack">
          <PredictionPanel match={match} balls={balls} />
          <CrowdPulse match={match} balls={balls} />
          <XPProgress />
          <FanDNA />
          <section className="panel">
            <SectionHeading title="Rivalry Rooms" />
            {!token || !user ? (
              <p className="muted">
                <Link className="text-link" to="/login">
                  Sign in
                </Link>{' '}
                to create or join private Rivalry Rooms.
              </p>
            ) : roomsQuery.isPending ? (
              <p className="muted">Loading your rooms…</p>
            ) : rooms.length === 0 ? (
              <p className="muted">You haven’t joined a Rivalry Room yet.</p>
            ) : (
              rooms.slice(0, 3).map((room) => (
                <div className="history-row" key={room.id}>
                  <span>
                    <Link className="text-link" to={`/rooms/${room.id}`}>
                      {room.name}
                    </Link>{' '}
                    · {room.memberCount} members
                  </span>
                  <b>{room.champion ? `${room.champion.displayName} (${room.champion.totalPoints} pts)` : 'Pending'}</b>
                </div>
              ))
            )}
            <Link className="text-link" to="/rooms" style={{ marginTop: '10px', display: 'inline-flex' }}>
              Manage rooms <ArrowRight size={16} />
            </Link>
          </section>
        </div>
      </div>
      <section className="home-section">
        <SectionHeading eyebrow="COLLECTION" title="Achievements" />
        <AchievementList />
      </section>
    </div>
  );
}
