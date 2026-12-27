import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useParams, Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, MessageCircle, Sparkles, Target, Radio } from 'lucide-react';
import type { BallCommentaryView } from '@krikbuzz/shared';
import { matches as previewFixtures } from '../data/demo';
import { DemoLabel } from '../components/layout/Layout';
import { Scoreboard, BallTimeline } from '../components/cricket/MatchComponents';
import { PredictionPanel, CrowdPulse, CrowdVsAI } from '../components/predictions/PredictionPanel';
import { Leaderboard } from '../components/gamification/ArenaComponents';
import { ChatPanel } from '../components/social/ChatPanel';
import { AskPanel } from '../components/ai/AskPanel';
import { Badge, Button } from '../components/ui/primitives';
import { ApiError, matchesApi } from '../lib/api';
import { subscribeMatchEvents, useLiveMatch } from '../hooks/useLiveMatch';

const RunChart = lazy(() => import('../components/cricket/RunChart'));
const tabs = [
  { name: 'Commentary', icon: Radio }, { name: 'Arena', icon: Target },
  { name: 'AI', icon: Sparkles }, { name: 'Chat', icon: MessageCircle },
] as const;
type Tab = typeof tabs[number]['name'];

export default function Stadium() {
  const { matchId } = useParams();
  const [tab, setTab] = useState<Tab>('Commentary');

  const previewFixture = previewFixtures.find((m) => m.id === matchId);
  const isUpcomingPreview = previewFixture?.status === 'upcoming';
  const apiMatchId = matchId === 'coastal-vs-metro' || !matchId ? 'demo' : matchId;

  const {
    match,
    balls,
    connectionStatus,
    isLoading,
    error,
    retry,
  } = useLiveMatch(apiMatchId, { enabled: !isUpcomingPreview });

  const queryClient = useQueryClient();
  const simulationCycle = match?.simulationCycle;

  const commentaryQuery = useQuery({
    queryKey: ['match-commentary', apiMatchId, simulationCycle],
    queryFn: () => matchesApi.getCommentary(apiMatchId, 20),
    enabled: !isUpcomingPreview && Boolean(match),
    staleTime: 10_000,
  });

  useEffect(() => {
    if (isUpcomingPreview) return;
    return subscribeMatchEvents(apiMatchId, (event) => {
      if (event.type === 'commentary:generated') {
        queryClient.setQueryData(
          ['match-commentary', apiMatchId, simulationCycle],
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
  }, [apiMatchId, balls, isUpcomingPreview, queryClient, simulationCycle]);

  const commentaryBySeq = useMemo(() => {
    const map: Record<number, BallCommentaryView> = {};
    for (const entry of commentaryQuery.data?.commentary ?? []) {
      map[entry.seq] = entry;
    }
    return map;
  }, [commentaryQuery.data]);

  if (isUpcomingPreview && previewFixture) {
    return (
      <div className="container page">
        <DemoLabel />
        <h1>
          {previewFixture.home} vs {previewFixture.away}
        </h1>
        <section className="panel">
          <Badge>DEMO UPCOMING</Badge>
          <p>
            {previewFixture.format} exhibition · {previewFixture.venue}
          </p>
          <p className="muted">This fixture has no live scoreboard yet.</p>
          <Link className="text-link" to="/">
            Back to Match Hub
          </Link>
        </section>
      </div>
    );
  }

  if (isLoading && !match) {
    return (
      <div className="container page stadium-page">
        <div className="page-heading">
          <div>
            <p className="eyebrow">MATCH CENTRE</p>
            <h1>Live Stadium</h1>
          </div>
          <Badge tone="muted">RECONNECTING</Badge>
        </div>
        <section className="panel loading" role="status" aria-live="polite">
          Loading live scoreboard and deliveries…
        </section>
      </div>
    );
  }

  if (error && !match) {
    const isNotFound = error instanceof ApiError && error.status === 404;

    if (isNotFound) {
      return (
        <div className="container page">
          <h1>Match not found</h1>
          <p className="muted">No live match exists with ID “{apiMatchId}”.</p>
          <Link className="text-link" to="/">
            Back to Match Hub
          </Link>
        </div>
      );
    }

    return (
      <div className="container page stadium-page">
        <div className="page-heading">
          <div>
            <p className="eyebrow">MATCH CENTRE</p>
            <h1>Live Stadium</h1>
          </div>
          <Badge tone="muted">{connectionStatus}</Badge>
        </div>
        <section className="panel" role="alert">
          <h2>Unable to load live scoreboard</h2>
          <p className="muted">{error.message}</p>
          <Button variant="secondary" size="small" onClick={retry}>
            Retry now
          </Button>
        </section>
      </div>
    );
  }

  if (!match) {
    return null;
  }

  const displayBalls = balls.filter((b) => b.simulationCycle === match.simulationCycle);
  const statusTone =
    connectionStatus === 'LIVE'
      ? 'live'
      : connectionStatus === 'RECONNECTING'
        ? 'gold'
        : 'muted';

  return (
    <div className="container page stadium-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">MATCH CENTRE</p>
          <h1>Live Stadium</h1>
          <p className="muted">
            {match.title} · {match.format} · {match.venue}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <Badge tone={statusTone}>{connectionStatus}</Badge>
          <DemoLabel />
        </div>
      </div>
      <div className="stadium-grid">
        <div className="stack">
          <Scoreboard match={match} />
          <BallTimeline balls={displayBalls} commentaryBySeq={commentaryBySeq} />
          <Suspense fallback={<div className="panel loading">Loading chart…</div>}>
            <RunChart balls={displayBalls} currentInnings={match.currentInnings} />
          </Suspense>
          <section className="panel">
            <div className="panel-title">
              <Activity size={19} />
              <h2>Match summary</h2>
            </div>
            <p className="muted">
              Cycle {match.simulationCycle} · Seq #{match.lastSeq} ·{' '}
              {match.status === 'INNINGS_BREAK'
                ? `Innings break — ${match.team2.name} need ${match.target ?? 0} to win.`
                : match.status === 'COMPLETE'
                  ? 'Match cycle completed — preparing next simulation cycle.'
                  : `${match.battingTeam} are ${match.runs}/${match.wickets} in ${match.overs} overs (CRR ${match.runRate.toFixed(2)}).`}
            </p>
          </section>
        </div>
        <div className="stack">
          <PredictionPanel match={match} balls={displayBalls} />
          <CrowdPulse match={match} balls={displayBalls} />
          <CrowdVsAI match={match} balls={displayBalls} />
          <Leaderboard matchId={match.matchId} />
        </div>
      </div>
      <Tabs.Root
        className="mobile-stadium-tabs"
        value={tab}
        onValueChange={(value) => setTab(value as Tab)}
      >
        <Tabs.List className="segmented tab-strip" aria-label="Stadium sections">
          {tabs.map((t) => (
            <Tabs.Trigger
              value={t.name}
              className={tab === t.name ? 'active' : ''}
              key={t.name}
            >
              <t.icon size={15} />
              {t.name}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="Commentary">
          <BallTimeline balls={displayBalls} commentaryBySeq={commentaryBySeq} />
        </Tabs.Content>
        <Tabs.Content value="Arena">
          <div className="stack">
            <CrowdPulse match={match} balls={displayBalls} />
            <Leaderboard matchId={match.matchId} />
          </div>
        </Tabs.Content>
        <Tabs.Content value="AI">
          <div className="stack">
            <AskPanel matchId={match.matchId} />
            <CrowdVsAI match={match} balls={displayBalls} />
          </div>
        </Tabs.Content>
        <Tabs.Content value="Chat">
          <ChatPanel matchId={match.matchId} />
        </Tabs.Content>
      </Tabs.Root>
      <div className="stadium-extra">
        <AskPanel matchId={match.matchId} />
        <ChatPanel matchId={match.matchId} />
      </div>
    </div>
  );
}
