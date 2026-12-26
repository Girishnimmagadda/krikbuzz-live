import { useCallback, useEffect, useState } from 'react';
import {
  Play,
  Square,
  StepForward,
  RotateCcw,
  Shield,
  Zap,
  AlertCircle,
  CheckCircle2,
  MessageSquareText,
  RefreshCw,
} from 'lucide-react';
import api, { getErrorMessage } from '../api/client';
import { useMatchSocket } from '../hooks/useMatchSocket';
import ScoreboardCard from '../components/ScoreboardCard';
import { ScoreboardSkeleton } from '../components/Skeleton';

const PRESET_DELIVERIES = [
  { label: 'Dot (0)', event: { eventType: 'run', runsOffBat: 0 } },
  { label: 'Single (1)', event: { eventType: 'run', runsOffBat: 1 } },
  { label: 'Two (2)', event: { eventType: 'run', runsOffBat: 2 } },
  { label: 'Four (4)', event: { eventType: 'run', runsOffBat: 4 } },
  { label: 'Six (6)', event: { eventType: 'run', runsOffBat: 6 } },
  { label: 'Wicket', event: { eventType: 'wicket', isWicket: true, wicketType: 'Caught' } },
  { label: 'Wide (+1)', event: { eventType: 'wide', extraRuns: 1 } },
  { label: 'No Ball (+1)', event: { eventType: 'no_ball', extraRuns: 1, runsOffBat: 0 } },
  { label: 'No Ball + 4', event: { eventType: 'no_ball', extraRuns: 1, runsOffBat: 4 } },
  { label: 'Bye (+1)', event: { eventType: 'bye', extraRuns: 1 } },
  { label: 'Leg Bye (+1)', event: { eventType: 'leg_bye', extraRuns: 1 } },
];

export default function AdminPage() {
  const { match, balls, loading, wsStatus, refresh } = useMatchSocket('demo');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type: 'ok'|'err', message }
  const [allQuestions, setAllQuestions] = useState([]);
  const [loadingQuestions, setLoadingQuestions] = useState(false);

  const loadAllQuestions = useCallback(async () => {
    setLoadingQuestions(true);
    try {
      const res = await api.get('/api/matches/demo/ask/history?scope=all&limit=100');
      setAllQuestions((res.data.history || []).reverse());
    } catch {
      // handled silently if offline
    } finally {
      setLoadingQuestions(false);
    }
  }, []);

  useEffect(() => {
    loadAllQuestions();
  }, [loadAllQuestions]);

  async function runAction(payload, successLabel) {
    setBusy(true);
    setFeedback(null);
    try {
      await api.post('/api/matches/demo/simulate', payload);
      setFeedback({ type: 'ok', message: successLabel });
      if (payload.action === 'start' || payload.action === 'stop') {
        await refresh();
      }
    } catch (err) {
      setFeedback({ type: 'err', message: getErrorMessage(err, 'Admin command failed.') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-pitch-400">
            <Shield className="h-3.5 w-3.5" aria-hidden="true" />
            Admin Console (Server RBAC Enforced)
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Match Simulator Controls
          </h1>
          <p className="text-sm text-slate-400">
            Control the live <code className="text-pitch-400">demo</code> match via{' '}
            <code className="text-slate-300">POST /api/matches/demo/simulate</code>.
          </p>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm ${
            feedback.type === 'err'
              ? 'border-red-500/30 bg-red-950/30 text-red-300'
              : 'border-pitch-500/30 bg-pitch-500/10 text-pitch-300'
          }`}
        >
          {feedback.type === 'err' ? (
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      <section className="card p-5 space-y-4">
        <h2 className="font-display text-base font-bold text-white">Simulator Lifecycle</h2>
        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => runAction({ action: 'start' }, 'Simulator started (3s interval).')}
            className="btn-primary"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            Start Live Loop
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => runAction({ action: 'stop' }, 'Simulator paused.')}
            className="btn-secondary"
          >
            <Square className="h-4 w-4" aria-hidden="true" />
            Pause Loop
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => runAction({ action: 'step' }, 'Bowled 1 random delivery.')}
            className="btn-secondary"
          >
            <StepForward className="h-4 w-4" aria-hidden="true" />
            Bowl Next Ball
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => runAction({ action: 'reset' }, 'Match reset to 0/0 (0.0 ov).')}
            className="btn-secondary border-red-500/40 text-red-300 hover:bg-red-950/40"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Reset Match
          </button>
        </div>
      </section>

      <section className="card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-pitch-400" aria-hidden="true" />
          <h2 className="font-display text-base font-bold text-white">Inject Custom Delivery</h2>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {PRESET_DELIVERIES.map((preset) => (
            <button
              key={preset.label}
              type="button"
              disabled={busy}
              onClick={() =>
                runAction({ action: 'step', event: preset.event }, `Injected: ${preset.label}`)
              }
              className="btn-secondary !px-3 !py-2 !text-xs justify-center"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </section>

      {loading && <ScoreboardSkeleton />}
      {!loading && match && (
        <ScoreboardCard match={match} recentBalls={balls} wsStatus={wsStatus} />
      )}

      <section className="card p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MessageSquareText className="h-4 w-4 text-pitch-400" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-white">
              All Fan Questions ({allQuestions.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={loadAllQuestions}
            className="btn-secondary !py-1 !px-2.5 !text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingQuestions ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>

        {allQuestions.length === 0 ? (
          <p className="text-sm text-slate-400">No fan questions recorded yet for this match.</p>
        ) : (
          <div className="divide-y divide-navy-800 max-h-96 overflow-y-auto">
            {allQuestions.map((q) => (
              <div key={q.questionId} className="py-3 first:pt-0 last:pb-0 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-pitch-300">
                    {q.userName} <span className="text-slate-500">({q.userEmail})</span>
                  </span>
                  <span className="rounded-full border border-navy-700 bg-navy-950 px-2 py-0.5 text-[10px] uppercase tracking-wider text-slate-300">
                    {q.questionType} · {q.status}
                  </span>
                </div>
                <p className="text-sm font-medium text-white">{q.question}</p>
                <p className="text-xs text-slate-300 whitespace-pre-line">{q.answer}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
