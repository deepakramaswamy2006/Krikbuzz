import { useEffect } from 'react';
import { Sparkles } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BallCommentaryView } from '@krikbuzz/shared';
import { DemoLabel } from '../components/layout/Layout';
import { AskPanel } from '../components/ai/AskPanel';
import { CrowdVsAI } from '../components/predictions/PredictionPanel';
import { subscribeMatchEvents, useLiveMatch } from '../hooks/useLiveMatch';
import { matchesApi } from '../lib/api';

export default function AiDesk() {
  const { match, balls } = useLiveMatch('demo');
  const queryClient = useQueryClient();
  const simulationCycle = match?.simulationCycle;

  const commentaryQuery = useQuery({
    queryKey: ['match-commentary', 'demo', simulationCycle],
    queryFn: () => matchesApi.getCommentary('demo', 20),
    enabled: Boolean(match),
    staleTime: 10_000,
  });

  const displayBalls = match
    ? balls.filter((b) => b.simulationCycle === match.simulationCycle)
    : [];
  const ballBySeq = new Map(displayBalls.map((b) => [b.seq, b]));
  const commentaryItems = [...(commentaryQuery.data?.commentary ?? [])].sort(
    (a, b) => b.seq - a.seq,
  );

  useEffect(() => {
    return subscribeMatchEvents('demo', (event) => {
      if (event.type === 'commentary:generated') {
        queryClient.setQueryData(
          ['match-commentary', 'demo', simulationCycle],
          (prev: { commentary: BallCommentaryView[] } | undefined) => {
            const existing = prev?.commentary ?? [];
            if (existing.some((c) => c.seq === event.seq)) return prev;
            const matchedBall = balls.find((b) => b.seq === event.seq);
            const nextItem: BallCommentaryView = {
              id: `ws-${event.seq}`,
              matchId: event.matchId,
              seq: event.seq,
              innings: matchedBall?.innings ?? 1,
              over: matchedBall?.over ?? 0,
              ball: matchedBall?.ball ?? 1,
              commentary: event.commentary,
              source: event.source,
              simulationCycle: simulationCycle ?? 1,
              createdAt: new Date().toISOString(),
            };
            return { commentary: [nextItem, ...existing].slice(0, 20) };
          },
        );
      }
    });
  }, [balls, queryClient, simulationCycle]);

  return (
    <div className="container page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">MATCH INTELLIGENCE</p>
          <h1>AI Match Desk</h1>
          <p className="muted">Explore the live story grounded in persisted match data.</p>
        </div>
        <DemoLabel ai />
      </div>
      <div className="arena-grid">
        <div className="stack">
          <AskPanel matchId={match?.matchId ?? 'demo'} />
          <section className="panel ai-panel">
            <div className="panel-title">
              <Sparkles size={20} />
              <h2>Commentary history</h2>
            </div>
            <p className="muted">Live AI commentary persisted per delivery</p>
            {commentaryQuery.isPending ? (
              <p className="muted">Loading commentary…</p>
            ) : commentaryItems.length === 0 ? (
              <p className="muted">Waiting for the next delivery commentary…</p>
            ) : (
              commentaryItems.slice(0, 6).map((item) => {
                const ball = ballBySeq.get(item.seq);
                const label = ball ? `${ball.over}.${ball.ball}` : `#${item.seq}`;
                return (
                  <div className="history-row" key={item.seq}>
                    <b>{label}</b>
                    <span>{item.commentary}</span>
                  </div>
                );
              })
            )}
          </section>
        </div>
        <div className="stack">
          <CrowdVsAI match={match} balls={displayBalls} />
          <section className="panel ai-panel">
            <h2>Innings summary</h2>
            <p className="muted">
              {match
                ? `Innings ${match.currentInnings} · Cycle ${match.simulationCycle}`
                : 'Loading live summary…'}
            </p>
            <p>
              {match
                ? match.status === 'INNINGS_BREAK'
                  ? `Innings break: ${match.team1.name} posted ${match.inningsHistory[0]?.runs ?? match.runs}/${match.inningsHistory[0]?.wickets ?? match.wickets}. ${match.team2.name} need ${match.target ?? 0} to win.`
                  : match.status === 'COMPLETE'
                    ? `${match.title} cycle ${match.simulationCycle} finished. ${match.battingTeam} ended at ${match.runs}/${match.wickets} in ${match.overs} overs.`
                    : `${match.battingTeam} are ${match.runs}/${match.wickets} in ${match.overs} overs against ${match.bowlingTeam} (CRR ${match.runRate.toFixed(2)}).`
                : 'Fetching live scorecard state from MongoDB…'}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
