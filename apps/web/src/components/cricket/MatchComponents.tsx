import { Link } from 'react-router';
import { ArrowRight, MapPin, Radio } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { BallCommentaryView, BallEvent, MatchDetail } from '@krikbuzz/shared';
import { type DemoMatch } from '../../data/demo';
import { Badge, EmptyState } from '../ui/primitives';

export function formatBallBadge(ball: BallEvent): {
  label: string;
  kind: 'normal' | 'boundary' | 'wicket';
} {
  if (ball.isWicket) return { label: 'W', kind: 'wicket' };
  if (ball.extraType === 'wide') return { label: ball.extras > 1 ? `${ball.extras}Wd` : 'Wd', kind: 'normal' };
  if (ball.extraType === 'no-ball') return { label: `${ball.runs}Nb`, kind: 'normal' };
  if (ball.extraType === 'bye') return { label: `${ball.extras}B`, kind: 'normal' };
  if (ball.extraType === 'leg-bye') return { label: `${ball.extras}Lb`, kind: 'normal' };
  if (ball.batterRuns === 4 || ball.batterRuns === 6) {
    return { label: String(ball.batterRuns), kind: 'boundary' };
  }
  return { label: String(ball.runs), kind: 'normal' };
}

function getTeamCode(match: MatchDetail, teamName: string): string {
  if (teamName === match.team1.name) return match.team1.shortName;
  if (teamName === match.team2.name) return match.team2.shortName;
  return teamName.slice(0, 3).toUpperCase();
}

function getStatusBadge(status: MatchDetail['status']): {
  label: string;
  tone: 'live' | 'gold' | 'muted';
} {
  switch (status) {
    case 'INNINGS_1':
    case 'INNINGS_2':
      return { label: 'SIMULATED LIVE MATCH', tone: 'live' };
    case 'INNINGS_BREAK':
      return { label: 'INNINGS BREAK', tone: 'gold' };
    case 'COMPLETE':
      return { label: 'MATCH COMPLETE', tone: 'muted' };
  }
}

export function TeamMark({ code, alternate = false }: { code: string; alternate?: boolean }) {
  return <span className={`team-mark ${alternate ? 'team-alt' : ''}`} aria-hidden="true">{code.slice(0, 2)}</span>;
}

export function MatchCard({ match }: { match: DemoMatch }) {
  return <motion.article className="match-card" whileHover={{ y: -3 }} transition={{ duration: .18 }}>
    <div className="match-image"><img src={match.image} alt="" loading="lazy" /><Badge tone={match.status === 'live' ? 'live' : 'muted'}>{match.status === 'live' ? 'SIMULATED LIVE' : 'DEMO UPCOMING'}</Badge></div>
    <div className="match-card-body"><div className="meta"><span>{match.format} · Exhibition</span><span><MapPin size={13} /> {match.venue}</span></div>
      <h3>{match.home} <span className="versus">vs</span> {match.away}</h3>
      <Link className="text-link" to={match.status === 'live' ? '/match/demo' : `/match/${match.id}`}>{match.status === 'live' ? 'Enter stadium' : 'View match preview'} <ArrowRight size={16} /></Link>
    </div>
  </motion.article>;
}

export function Scoreboard({ match }: { match: MatchDetail }) {
  const statusBadge = getStatusBadge(match.status);
  const battingCode = getTeamCode(match, match.battingTeam);

  return (
    <section className="scoreboard panel">
      <div className="score-top">
        <Badge tone={statusBadge.tone}>{statusBadge.label}</Badge>
        <span className="meta">
          {match.format} · {match.venue} · Cycle {match.simulationCycle}
        </span>
      </div>
      <div className="score-main">
        <div className="score-team">
          <TeamMark code={battingCode} alternate={match.battingTeam === match.team2.name} />
          <div>
            <small>Batting · vs {match.bowlingTeam}</small>
            <h2>{match.battingTeam}</h2>
          </div>
        </div>
        <motion.div
          key={`${match.simulationCycle}-${match.currentInnings}-${match.runs}-${match.wickets}`}
          className="score-number"
          initial={{ opacity: 0.65, y: 3 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2 }}
        >
          {match.runs}
          <span>/{match.wickets}</span>
        </motion.div>
      </div>
      <div className="score-stats">
        <span>{match.overs} overs</span>
        <span>
          CRR <b>{match.runRate.toFixed(2)}</b>
        </span>
        <span>Innings {match.currentInnings}</span>
        {match.target !== null && (
          <span>
            Target <b>{match.target}</b>
          </span>
        )}
      </div>
      <div className="players">
        <div>
          <small>Batters</small>
          {match.currentBatters.length > 0 ? (
            match.currentBatters.map((batter) => (
              <b key={batter.name}>
                {batter.name}{' '}
                <em>
                  {batter.runs}
                  {batter.onStrike ? '*' : ''} ({batter.balls})
                </em>
              </b>
            ))
          ) : (
            <span className="muted">Innings completed</span>
          )}
        </div>
        <div>
          <small>Bowler</small>
          {match.currentBowler ? (
            <>
              <b>
                {match.currentBowler.name}{' '}
                <em>
                  {match.currentBowler.wickets}/{match.currentBowler.runsConceded}
                </em>
              </b>
              <span>
                {match.bowlingTeam} · {match.currentBowler.overs} ov
              </span>
            </>
          ) : (
            <span>{match.bowlingTeam}</span>
          )}
        </div>
      </div>
    </section>
  );
}

export function BallTimeline({
  balls,
  commentaryBySeq,
}: {
  balls: BallEvent[];
  commentaryBySeq?: Record<number, BallCommentaryView>;
}) {
  const recentStrip = balls.slice(-12);
  const latestFeed = [...balls].reverse().slice(0, 6);

  return (
    <section className="panel">
      <div className="panel-title">
        <Radio size={19} />
        <h2>Ball-by-ball feed</h2>
      </div>
      {balls.length === 0 ? (
        <EmptyState>Waiting for the first delivery of this innings…</EmptyState>
      ) : (
        <>
          <div className="ball-strip">
            {recentStrip.map((d) => {
              const badge = formatBallBadge(d);
              return (
                <span
                  key={d.seq}
                  title={`${d.over}.${d.ball} · ${d.commentaryInput}`}
                  className={`ball ball-${badge.kind}`}
                >
                  {badge.label}
                </span>
              );
            })}
          </div>
          <div className="delivery-list">
            {latestFeed.map((d) => {
              const badge = formatBallBadge(d);
              const commentary = commentaryBySeq?.[d.seq];
              return (
                <div key={d.seq}>
                  <b>{badge.label}</b>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <span>
                      {d.over}.{d.ball} · {d.commentaryInput}
                    </span>
                    <AnimatePresence mode="wait">
                      {commentary ? (
                        <motion.p
                          key={`ai-${d.seq}`}
                          className="muted"
                          style={{ margin: '4px 0 0', fontSize: '0.88rem' }}
                          initial={{ opacity: 0, y: 4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.2 }}
                        >
                          {commentary.commentary}
                        </motion.p>
                      ) : (
                        <motion.p
                          key={`pending-${d.seq}`}
                          className="muted"
                          style={{ margin: '4px 0 0', fontSize: '0.8rem', opacity: 0.7 }}
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 0.7 }}
                          exit={{ opacity: 0 }}
                        >
                          AI commentary pending…
                        </motion.p>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
