import { useMemo, useState } from 'react';
import { ListOrdered, RefreshCw, Wifi, WifiOff } from 'lucide-react';
import { useMatchSocket } from '../hooks/useMatchSocket';
import BallPill from '../components/BallPill';
import { ScoreboardSkeleton } from '../components/Skeleton';
import { EmptyState, ErrorState } from '../components/StateViews';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'boundaries', label: '4s & 6s' },
  { id: 'wickets', label: 'Wickets' },
  { id: 'extras', label: 'Extras' },
];

export default function CommentaryPage() {
  const { match, balls, loading, error, wsStatus, lastSeq, refresh } = useMatchSocket('demo');
  const [filter, setFilter] = useState('all');
  const [inningsFilter, setInningsFilter] = useState('all');

  const filteredBalls = useMemo(() => {
    const list = balls.filter((b) => {
      if (inningsFilter !== 'all' && String(b.inningsNo) !== inningsFilter) return false;
      if (filter === 'boundaries') return b.runsOffBat === 4 || b.runsOffBat === 6;
      if (filter === 'wickets') return b.isWicket || b.eventType === 'wicket';
      if (filter === 'extras') return b.extraRuns > 0;
      return true;
    });
    return [...list].reverse();
  }, [balls, filter, inningsFilter]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Ball-by-Ball Commentary
          </h1>
          <p className="text-sm text-slate-400">
            {match ? `${match.title} · Latest seq #${lastSeq}` : 'Live delivery stream'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
              wsStatus === 'live'
                ? 'border-pitch-500/35 bg-pitch-500/15 text-pitch-400'
                : wsStatus === 'guest'
                ? 'border-navy-600 bg-navy-800 text-slate-300'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
            }`}
          >
            {wsStatus === 'live' ? (
              <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {wsStatus === 'live'
              ? 'WS Live'
              : wsStatus === 'guest'
              ? 'REST Sync'
              : 'Syncing...'}
          </span>
          <button type="button" onClick={refresh} className="btn-secondary !py-1.5 !text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Event filters">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition border ${
                filter === item.id
                  ? 'border-pitch-500 bg-pitch-500/15 text-pitch-400'
                  : 'border-navy-700 bg-navy-900 text-slate-300 hover:border-navy-500'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter by innings"
          value={inningsFilter}
          onChange={(e) => setInningsFilter(e.target.value)}
          className="rounded-xl border border-navy-700 bg-navy-900 px-3 py-1.5 text-xs font-medium text-slate-200 focus:border-pitch-500 focus:outline-none"
        >
          <option value="all">All Innings</option>
          <option value="1">Innings 1</option>
          <option value="2">Innings 2</option>
        </select>
      </div>

      {loading && <ScoreboardSkeleton />}
      {!loading && error && <ErrorState message={error} onRetry={refresh} />}

      {!loading && !error && filteredBalls.length === 0 && (
        <EmptyState
          icon={ListOrdered}
          title="No deliveries match yet"
          message={
            balls.length === 0
              ? 'Waiting for the live demo simulator to bowl the next ball.'
              : 'Try changing the event or innings filter.'
          }
        />
      )}

      {!loading && !error && filteredBalls.length > 0 && (
        <div className="card divide-y divide-navy-800 overflow-hidden">
          {filteredBalls.map((ball) => (
            <article key={ball.seq} className="p-4 sm:p-5 flex items-start gap-3.5 animate-fadeIn">
              <BallPill ball={ball} />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span className="font-bold text-white tabular-nums">
                    Over {ball.overNo - 1}.{ball.ballInOver}
                  </span>
                  <span className="rounded bg-navy-800 px-1.5 py-0.5 font-mono text-[11px] text-pitch-400">
                    seq #{ball.seq}
                  </span>
                  <span>Inn {ball.inningsNo}</span>
                  {!ball.isLegal && (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
                      Illegal delivery
                    </span>
                  )}
                  <span className="ml-auto font-display font-bold text-slate-100 tabular-nums">
                    {ball.teamRunsAfter}/{ball.wicketsAfter} ({ball.oversAfter})
                  </span>
                </div>
                <p className="text-sm text-slate-200">{ball.description}</p>
                {ball.aiCommentary && (
                  <p className="rounded-lg border border-pitch-500/20 bg-pitch-500/5 px-3 py-1.5 text-xs text-pitch-300 italic">
                    AI: {ball.aiCommentary}
                  </p>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
