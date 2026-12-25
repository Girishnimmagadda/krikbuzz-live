import { useCallback, useEffect, useState } from 'react';
import { Trophy, RefreshCw, Medal } from 'lucide-react';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useMatchSocket } from '../hooks/useMatchSocket';
import { ScoreboardSkeleton } from '../components/Skeleton';
import { EmptyState, ErrorState } from '../components/StateViews';

export default function LeaderboardPage() {
  const { user } = useAuth();
  const { predictionsVersion } = useMatchSocket('demo');

  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadLeaderboard = useCallback(async () => {
    setError('');
    try {
      const res = await api.get('/api/matches/demo/leaderboard');
      setRows(res.data.leaderboard || []);
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to load leaderboard.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLeaderboard();
  }, [loadLeaderboard, predictionsVersion]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Live Fan Leaderboard
          </h1>
          <p className="text-sm text-slate-400">
            Ranked live from PostgreSQL prediction scores (10 pts exact · 3 pts adjacent).
          </p>
        </div>
        <button type="button" onClick={loadLeaderboard} className="btn-secondary !py-1.5 !text-xs">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {loading && <ScoreboardSkeleton />}
      {!loading && error && <ErrorState message={error} onRetry={loadLeaderboard} />}

      {!loading && !error && rows.length === 0 && (
        <EmptyState
          icon={Trophy}
          title="No rankings yet"
          message="Submit predictions on upcoming overs. Rankings update automatically when each over finishes."
        />
      )}

      {!loading && !error && rows.length > 0 && (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-navy-800 bg-navy-800/60 text-xs uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-5 py-3">Rank</th>
                  <th className="px-5 py-3">Fan</th>
                  <th className="px-5 py-3 text-center">Exact (+10)</th>
                  <th className="px-5 py-3 text-center">Adj (+3)</th>
                  <th className="px-5 py-3 text-center">Scored / Total</th>
                  <th className="px-5 py-3 text-right">Points</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-navy-800">
                {rows.map((row) => {
                  const isMe = user?.id === row.userId;
                  return (
                    <tr
                      key={row.userId}
                      className={isMe ? 'bg-pitch-500/10' : 'hover:bg-navy-800/40 transition'}
                    >
                      <td className="px-5 py-3.5 font-display font-bold tabular-nums">
                        {row.rank <= 3 ? (
                          <span
                            className={`inline-flex items-center gap-1 ${
                              row.rank === 1
                                ? 'text-amber-300'
                                : row.rank === 2
                                ? 'text-slate-200'
                                : 'text-orange-300'
                            }`}
                          >
                            <Medal className="h-4 w-4" aria-hidden="true" />#{row.rank}
                          </span>
                        ) : (
                          <span className="text-slate-400">#{row.rank}</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 font-semibold text-white">
                        {row.name}{' '}
                        {isMe && (
                          <span className="ml-1.5 rounded-full bg-pitch-500/20 px-2 py-0.5 text-[10px] uppercase tracking-wider text-pitch-300">
                            You
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-center text-pitch-400 font-semibold tabular-nums">
                        {row.exactHits}
                      </td>
                      <td className="px-5 py-3.5 text-center text-amber-300 font-semibold tabular-nums">
                        {row.adjacentHits}
                      </td>
                      <td className="px-5 py-3.5 text-center text-slate-300 tabular-nums">
                        {row.scoredCount} / {row.totalPredictions}
                      </td>
                      <td className="px-5 py-3.5 text-right font-display text-lg font-bold text-white tabular-nums">
                        {row.totalPoints}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
