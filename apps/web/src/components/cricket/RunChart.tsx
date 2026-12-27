import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import type { BallEvent } from '@krikbuzz/shared';

export default function RunChart({
  balls = [],
  currentInnings = 1,
}: {
  balls?: BallEvent[];
  currentInnings?: 1 | 2;
}) {
  const inningsBalls = balls.filter((b) => b.innings === currentInnings);
  const byOver = new Map<number, number>();
  let cumulative = 0;

  for (const ball of inningsBalls) {
    cumulative += ball.runs;
    byOver.set(ball.over + 1, cumulative);
  }

  const data = Array.from(byOver.entries()).map(([over, runs]) => ({
    over: String(over),
    runs,
  }));

  return (
    <section className="panel">
      <div className="panel-title">
        <h2>Run progression</h2>
      </div>
      <p className="muted">
        {data.length > 0
          ? `Innings ${currentInnings} cumulative runs by over`
          : 'Waiting for deliveries to plot innings progression'}
      </p>
      {data.length > 0 && (
        <div className="chart">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 12, right: 12, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="areaFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#19D69A" stopOpacity={0.4} />
                  <stop offset="100%" stopColor="#19D69A" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#26334b" strokeDasharray="3 4" />
              <XAxis dataKey="over" stroke="#94a3b8" />
              <YAxis stroke="#94a3b8" />
              <Tooltip contentStyle={{ background: '#151e31', border: '1px solid #34425a', borderRadius: 10 }} />
              <Area type="monotone" dataKey="runs" stroke="#19D69A" fill="url(#areaFill)" isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
