import { Link } from 'react-router-dom';
import {
  Activity,
  RefreshCw,
  Target,
  MessageSquare,
  Sparkles,
  ListOrdered,
  Wifi,
  WifiOff,
  ArrowRight,
  LogIn,
} from 'lucide-react';
import { useMatchSocket } from '../hooks/useMatchSocket';
import { useAuth } from '../context/AuthContext';
import ScoreboardCard from '../components/ScoreboardCard';
import BallPill from '../components/BallPill';
import { ScoreboardSkeleton } from '../components/Skeleton';
import { EmptyState, ErrorState } from '../components/StateViews';
import LiveBadge from '../components/LiveBadge';

function WsStatusBadge({ status, lastSeq }) {
  if (status === 'live') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-pitch-500/35 bg-pitch-500/15 px-3 py-1 text-xs font-semibold text-pitch-400">
        <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
        Live WS · #{lastSeq}
      </span>
    );
  }
  if (status === 'replaying' || status === 'connecting') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/10 px-3 py-1 text-xs font-semibold text-amber-300">
        <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        {status === 'replaying' ? 'Replaying...' : 'Connecting...'}
      </span>
    );
  }
  if (status === 'guest') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-navy-600 bg-navy-800 px-3 py-1 text-xs font-medium text-slate-300">
        <Activity className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
        REST Live Sync
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-red-500/30 bg-red-950/30 px-3 py-1 text-xs font-semibold text-red-300">
      <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
      Reconnecting...
    </span>
  );
}

export default function DashboardPage() {
  const { isAuthenticated } = useAuth();
  const { match, balls, loading, error, wsStatus, replayInfo, lastSeq, refresh } =
    useMatchSocket('demo');

  const latestFeed = [...balls].reverse().slice(0, 6);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Live Match Centre
          </h1>
          <p className="text-sm text-slate-400">
            Real-time ball-by-ball updates streamed over WebSockets with ordered replay.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <WsStatusBadge status={wsStatus} lastSeq={lastSeq} />
          <button type="button" onClick={refresh} className="btn-secondary !py-1.5 !text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Sync
          </button>
        </div>
      </div>

      {!isAuthenticated && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-pitch-500/25 bg-pitch-500/10 px-4 py-3 text-sm">
          <p className="text-slate-200">
            Viewing live REST snapshots. Sign in for authenticated instant WebSocket streaming,
            predictions, fan chat, and AI Q&amp;A.
          </p>
          <Link to="/login" className="btn-primary !py-1.5 !px-3 !text-xs shrink-0">
            <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
            Sign In
          </Link>
        </div>
      )}

      {replayInfo && replayInfo.replayedCount > 0 && (
        <div className="rounded-xl border border-navy-700 bg-navy-900/70 px-4 py-2 text-xs text-slate-400">
          Synced <strong className="text-pitch-400">{replayInfo.replayedCount}</strong> missed ball
          {replayInfo.replayedCount === 1 ? '' : 's'} from sequence #{replayInfo.since}
          {replayInfo.flushedCount > 0 ? ` (+${replayInfo.flushedCount} buffered live)` : ''}.
        </div>
      )}

      {loading && <ScoreboardSkeleton />}

      {!loading && error && (
        <ErrorState title="Backend unreachable" message={error} onRetry={refresh} />
      )}

      {!loading && !error && !match && (
        <EmptyState
          icon={Activity}
          title="No live match found"
          message="Seed the database to bootstrap the always-live demo match."
        />
      )}

      {!loading && !error && match && (
        <ScoreboardCard match={match} recentBalls={balls} wsStatus={wsStatus} />
      )}

      {!loading && !error && latestFeed.length > 0 && (
        <section aria-label="Latest commentary" className="card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-bold text-white">Latest Deliveries</h2>
            <Link
              to="/commentary"
              className="inline-flex items-center gap-1 text-xs font-semibold text-pitch-400 hover:text-pitch-300"
            >
              View all ({balls.length})
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
          <div className="divide-y divide-navy-800">
            {latestFeed.map((ball) => (
              <div key={ball.seq} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                <BallPill ball={ball} size="sm" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    <span className="font-semibold text-slate-200 tabular-nums">
                      Ov {ball.overNo - 1}.{ball.ballInOver}
                    </span>
                    <span className="text-pitch-400 font-mono">#{ball.seq}</span>
                    <span>Innings {ball.inningsNo}</span>
                    <span className="ml-auto tabular-nums font-semibold text-white">
                      {ball.teamRunsAfter}/{ball.wicketsAfter}
                    </span>
                  </div>
                  <p className="text-sm text-slate-200">{ball.description}</p>
                  {ball.aiCommentary && (
                    <p className="text-xs text-pitch-300/90 italic">{ball.aiCommentary}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section aria-label="Match centre features" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Link
          to="/commentary"
          className="card p-4 transition hover:border-pitch-500/50 hover:bg-navy-800/70 group"
        >
          <div className="flex items-center justify-between">
            <ListOrdered className="h-5 w-5 text-pitch-400" aria-hidden="true" />
            <LiveBadge status="live" label="Live" />
          </div>
          <h3 className="mt-3 font-display font-semibold text-white group-hover:text-pitch-400 transition">
            Ball-by-Ball
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            Full ordered commentary feed with sequence replay &amp; filters.
          </p>
        </Link>

        <Link
          to="/predictions"
          className="card p-4 transition hover:border-pitch-500/50 hover:bg-navy-800/70 group"
        >
          <div className="flex items-center justify-between">
            <Target className="h-5 w-5 text-pitch-400" aria-hidden="true" />
            <LiveBadge status="live" label="Live" />
          </div>
          <h3 className="mt-3 font-display font-semibold text-white group-hover:text-pitch-400 transition">
            Over Predictions
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            0-5, 6-10, 11+ buckets · 10 pts exact, 3 pts adjacent.
          </p>
        </Link>

        <Link
          to="/chat"
          className="card p-4 transition hover:border-pitch-500/50 hover:bg-navy-800/70 group"
        >
          <div className="flex items-center justify-between">
            <MessageSquare className="h-5 w-5 text-pitch-400" aria-hidden="true" />
            <LiveBadge status="live" label="Live" />
          </div>
          <h3 className="mt-3 font-display font-semibold text-white group-hover:text-pitch-400 transition">
            Fan Chat
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            Real-time moderated chat (5 msgs / 10s rate limit).
          </p>
        </Link>

        <Link
          to="/ask"
          className="card p-4 transition hover:border-pitch-500/50 hover:bg-navy-800/70 group"
        >
          <div className="flex items-center justify-between">
            <Sparkles className="h-5 w-5 text-pitch-400" aria-hidden="true" />
            <LiveBadge status="live" label="Live" />
          </div>
          <h3 className="mt-3 font-display font-semibold text-white group-hover:text-pitch-400 transition">
            Ask the Match AI
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            Gemini answers grounded strictly on verified PostgreSQL stats.
          </p>
        </Link>
      </section>
    </div>
  );
}
