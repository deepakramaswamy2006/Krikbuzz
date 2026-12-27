import { Link } from 'react-router';
import { ArrowRight, ArrowUpRight, Flame, Radio, Sparkles, Target, Trophy, Users, Dna, Swords } from 'lucide-react';
import { motion, useScroll, useTransform, useReducedMotion } from 'motion/react';
import { useRef } from 'react';
import { matches } from '../data/demo';
import { Badge, SectionHeading, Avatar } from '../components/ui/primitives';
import { MatchCard, TeamMark } from '../components/cricket/MatchComponents';
import { XPProgress } from '../components/gamification/ArenaComponents';
import { useLiveMatch } from '../hooks/useLiveMatch';

export default function Home() {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start start', 'end start'] });
  const y = useTransform(scrollYProgress, [0, 1], ['0%', '15%']);
  const reduced = useReducedMotion();

  const { match: liveMatch, connectionStatus, isLoading } = useLiveMatch('demo');
  const battingShort =
    liveMatch && liveMatch.battingTeam === liveMatch.team2.name
      ? liveMatch.team2.shortName
      : (liveMatch?.team1.shortName ?? 'CST');
  const bowlingShort =
    liveMatch && liveMatch.bowlingTeam === liveMatch.team1.name
      ? liveMatch.team1.shortName
      : (liveMatch?.team2.shortName ?? 'MTT');

  return <>
    <section className="home-hero" ref={ref}>
      <motion.div className="hero-photo" style={{ y: reduced ? 0 : y }} aria-hidden="true" />
      <div className="hero-shade" aria-hidden="true" />
      <div className="container hero-grid">
        <motion.div className="hero-copy" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .55 }}>
          <div className="hero-kicker"><span className="kicker-line" /> MATCH HUB <span className="kicker-separator">/</span> FAN ARENA</div>
          <h1>Every ball.<br /><span>Your call.</span></h1>
          <p>Don’t just watch the game. Play every ball.</p>
          <div className="hero-actions">
            <Link className="button button-primary" to="/match/demo">Enter the stadium <ArrowRight size={19} /></Link>
            <Link className="button button-secondary" to="/arena">Explore the fan arena <ArrowUpRight size={17} /></Link>
          </div>
        </motion.div>
        <motion.div className="hero-match" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: .15, duration: .45 }}>
          <div className="hero-match-top"><Badge tone={connectionStatus === 'LIVE' ? 'live' : connectionStatus === 'RECONNECTING' ? 'gold' : 'muted'}>{connectionStatus}</Badge><span>{liveMatch?.format ?? 'T20'}</span></div>
          <div className="hero-match-team">
            <TeamMark code={battingShort} />
            <div><small>Batting</small><b>{liveMatch?.battingTeam ?? 'Coastal Strikers'}</b></div>
            <strong>{liveMatch ? liveMatch.runs : '—'}<span>{liveMatch ? `/${liveMatch.wickets}` : ''}</span></strong>
          </div>
          <div className="hero-match-team secondary-team">
            <TeamMark code={bowlingShort} alternate />
            <div><small>Bowling</small><b>{liveMatch?.bowlingTeam ?? 'Metro Titans'}</b></div>
            <span>{liveMatch ? `${liveMatch.overs} ov` : isLoading ? 'Loading…' : 'Offline'}</span>
          </div>
          <Link to="/match/demo" className="hero-match-link">Open match centre <ArrowRight size={16} /></Link>
        </motion.div>
      </div>
      <div className="hero-bottom"><span><Radio size={15} /> {liveMatch ? `Live simulator · Cycle ${liveMatch.simulationCycle}` : 'Simulated match preview'}</span><span>THE CRICKET FAN ARENA</span></div>
    </section>
    <div className="container home-content">
      <div className="home-columns">
        <section>
          <SectionHeading eyebrow="MATCH DISCOVERY" title="Coming up next" action={<Link className="text-link" to="/match/coastal-vs-metro">Match centre <ArrowRight size={16} /></Link>} />
          <div className="match-grid">{matches.slice(1).map(m => <MatchCard key={m.id} match={m} />)}</div>
        </section>
        <aside className="stack">
          <section className="quest-card"><div className="panel-title"><span className="icon-box gold"><Target size={21} /></span><div><p className="eyebrow">DAILY QUEST</p><h2>Call the next over</h2></div></div>
            <p>Pick a run bucket in the stadium to try your first demo prediction.</p>
            <Link className="text-link" to="/match/coastal-vs-metro">Start quest <ArrowRight size={16} /></Link>
          </section>
          <XPProgress />
        </aside>
      </div>
      <section className="home-section"><SectionHeading eyebrow="INSIDE THE ARENA" title="More ways to play" />
        <div className="feature-grid">
          {[
            { icon: Dna, title: 'Fan DNA', text: 'Explore your sample prediction personality.', to: '/profile' },
            { icon: Target, title: 'Crowd Pulse', text: 'See how the demo crowd reads the next over.', to: '/match/coastal-vs-metro' },
            { icon: Sparkles, title: 'Crowd vs AI', text: 'Compare a crowd call with an AI example.', to: '/ai' },
            { icon: Swords, title: 'Rivalry Rooms', text: 'Create a local room or explore a league.', to: '/rooms' },
          ].map(f => <Link to={f.to} className="feature-tile" key={f.title}><f.icon size={23} /><ArrowUpRight className="tile-arrow" size={17} /><h3>{f.title}</h3><p>{f.text}</p></Link>)}
        </div>
      </section>
      <div className="home-bottom-grid">
        <section className="panel"><SectionHeading eyebrow="FAN ACTIVITY" title="Around the arena" action={<Link className="text-link" to="/fan-zone">Fan Zone <ArrowRight size={15} /></Link>} />
          <div className="activity-line"><Avatar initials="NR" tone="violet" /><p><b>Nisha Rao</b> shared a match discussion.<small>Demo activity · just now</small></p></div>
          <div className="activity-line"><Avatar initials="AM" /><p><b>Aarav Mehta</b> earned First Call.<small>Demo activity · 4 min ago</small></p></div>
        </section>
        <section className="panel"><SectionHeading eyebrow="RECENT ACHIEVEMENTS" title="Your trophy shelf" action={<Link className="text-link" to="/profile">Profile <ArrowRight size={15} /></Link>} />
          <div className="trophy-preview"><Trophy size={22} /> First call <Flame size={22} /> On a roll</div>
        </section>
      </div>
      <section className="home-section panel room-banner"><Users size={26} /><div><p className="eyebrow">RIVALRY ROOMS</p><h2>Bring your circle into the arena</h2><p className="muted">Explore local room previews and match standings.</p></div><Link className="button button-secondary" to="/rooms">Explore rooms <ArrowRight size={16} /></Link></section>
    </div>
  </>;
}
