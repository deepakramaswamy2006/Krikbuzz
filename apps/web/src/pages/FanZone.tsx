import { Link } from 'react-router';
import { ArrowRight } from 'lucide-react';
import { DemoLabel } from '../components/layout/Layout';
import { ChatPanel } from '../components/social/ChatPanel';
import { Avatar } from '../components/ui/primitives';
import { useLiveMatch } from '../hooks/useLiveMatch';
import { useAuthStore } from '../store/authStore';

export default function FanZone() {
  const { match } = useLiveMatch('demo');
  const user = useAuthStore((s) => s.user);
  const initials = user
    ? user.name
        .trim()
        .split(/\s+/)
        .map((p) => p[0] ?? '')
        .join('')
        .slice(0, 2)
        .toUpperCase()
    : 'GF';

  return (
    <div className="container page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">THE CROWD</p>
          <h1>Fan Zone</h1>
          <p className="muted">Discuss the live match with verified fans in real time.</p>
        </div>
        <DemoLabel />
      </div>
      <div className="arena-grid">
        <ChatPanel matchId="demo" />
        <div className="stack">
          <section className="panel">
            <h2>Match discussion</h2>
            <p className="muted">
              {match
                ? `${match.title} · ${match.battingTeam} ${match.runs}/${match.wickets} (${match.overs} ov)`
                : 'Coastal Strikers vs Metro Titans'}
            </p>
            <Link className="text-link" to="/match/demo">
              Open stadium <ArrowRight size={16} />
            </Link>
          </section>
          <section className="panel">
            <h2>Your status</h2>
            <div className="activity-line">
              <Avatar initials={initials || 'GF'} tone="violet" />
              <p>
                <b>{user ? user.name : 'Guest viewer'}</b>
                <small>
                  {user
                    ? 'Authenticated · AI moderation active'
                    : 'Sign in to post and earn XP'}
                </small>
              </p>
            </div>
          </section>
          <section className="panel">
            <h2>Rivalry Rooms</h2>
            <p className="muted">Create or join a private league with invite codes.</p>
            <Link className="text-link" to="/rooms">
              Explore rooms <ArrowRight size={16} />
            </Link>
          </section>
        </div>
      </div>
    </div>
  );
}
