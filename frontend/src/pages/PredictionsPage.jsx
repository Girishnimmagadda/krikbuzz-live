import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Target,
  Lock,
  CheckCircle2,
  AlertCircle,
  LogIn,
  Clock,
  Award,
} from 'lucide-react';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useMatchSocket } from '../hooks/useMatchSocket';
import { ScoreboardSkeleton } from '../components/Skeleton';
import { EmptyState } from '../components/StateViews';

const BUCKETS = [
  { label: '0-5', title: 'Tight Over', desc: '0 to 5 total runs (incl. extras)' },
  { label: '6-10', title: 'Balanced Over', desc: '6 to 10 total runs (incl. extras)' },
  { label: '11+', title: 'Big Over', desc: '11 or more total runs (incl. extras)' },
];

export default function PredictionsPage() {
  const { isAuthenticated } = useAuth();
  const { match, balls, loading, predictionsVersion } = useMatchSocket('demo');

  const [myPredictions, setMyPredictions] = useState([]);
  const [selectedOver, setSelectedOver] = useState(null);
  const [selectedBucket, setSelectedBucket] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type: 'ok'|'err', message }

  const loadPredictions = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const res = await api.get('/api/matches/demo/predictions');
      setMyPredictions(res.data.predictions || []);
    } catch {
      // keep silent; UI shows submit errors inline
    }
  }, [isAuthenticated]);

  useEffect(() => {
    loadPredictions();
  }, [loadPredictions, predictionsVersion]);

  const overOptions = useMemo(() => {
    if (!match) return [];
    const innNo = match.currentInningsNo;
    const maxOvers = match.oversPerInnings;
    const options = [];

    for (let overNo = 1; overNo <= maxOvers; overNo++) {
      const hasBall = balls.some((b) => b.inningsNo === innNo && b.overNo === overNo);
      const currentLegal = match.currentInnings?.legalBalls || 0;
      const currentOver = Math.floor(currentLegal / 6) + 1;
      const locked = match.status === 'completed' || overNo < currentOver || hasBall;
      const alreadyPredicted = myPredictions.some(
        (p) => p.inningsNo === innNo && p.overNo === overNo
      );
      options.push({ inningsNo: innNo, overNo, locked, alreadyPredicted });
    }
    return options;
  }, [match, balls, myPredictions]);

  useEffect(() => {
    if (!overOptions.length) return;
    const currentStillOpen =
      selectedOver &&
      overOptions.some(
        (o) =>
          o.inningsNo === selectedOver.inningsNo &&
          o.overNo === selectedOver.overNo &&
          !o.locked &&
          !o.alreadyPredicted
      );
    if (!currentStillOpen) {
      const firstOpen = overOptions.find((o) => !o.locked && !o.alreadyPredicted);
      if (firstOpen) {
        setSelectedOver({ inningsNo: firstOpen.inningsNo, overNo: firstOpen.overNo });
      } else {
        setSelectedOver(null);
      }
    }
  }, [overOptions, selectedOver]);

  const totalPoints = useMemo(
    () => myPredictions.reduce((sum, p) => sum + (p.pointsAwarded || 0), 0),
    [myPredictions]
  );

  async function handleSubmit(e) {
    e.preventDefault();
    if (!selectedOver || !selectedBucket) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await api.post('/api/matches/demo/predictions', {
        inningsNo: selectedOver.inningsNo,
        overNo: selectedOver.overNo,
        bucket: selectedBucket,
      });
      setFeedback({
        type: 'ok',
        message: `Locked in ${selectedBucket} runs for Innings ${selectedOver.inningsNo}, Over ${selectedOver.overNo}.`,
      });
      setSelectedBucket('');
      await loadPredictions();
    } catch (err) {
      setFeedback({
        type: 'err',
        message: getErrorMessage(err, 'Could not submit prediction.'),
      });
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <ScoreboardSkeleton />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Over Run Predictions
          </h1>
          <p className="text-sm text-slate-400">
            Predict total runs in an upcoming over. <strong className="text-pitch-400">10 pts</strong>{' '}
            exact bucket · <strong className="text-amber-300">3 pts</strong> adjacent bucket.
          </p>
        </div>
        {isAuthenticated && (
          <div className="card !rounded-xl px-4 py-2 flex items-center gap-2">
            <Award className="h-4 w-4 text-pitch-400" aria-hidden="true" />
            <span className="text-xs text-slate-400">Your Score</span>
            <span className="font-display text-lg font-bold text-white tabular-nums">
              {totalPoints}
            </span>
          </div>
        )}
      </div>

      {!isAuthenticated ? (
        <EmptyState
          icon={Target}
          title="Sign in to make predictions"
          message="Predictions are tied to your fan account, locked at over start, and automatically scored onto the live leaderboard."
          action={
            <Link to="/login" className="btn-primary">
              <LogIn className="h-4 w-4" aria-hidden="true" />
              Sign In to Predict
            </Link>
          }
        />
      ) : (
        <>
          <section className="card p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-white">
                {match
                  ? `Innings ${match.currentInningsNo} · ${match.currentInnings?.battingTeam || ''} (${match.currentInnings?.runs || 0}/${match.currentInnings?.wickets || 0}, ${match.currentInnings?.overs || '0.0'} ov)`
                  : 'Select an upcoming over'}
              </h2>
              <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
                <Lock className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                Locks at first ball of over
              </span>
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

            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                1. Choose Over
              </p>
              <div className="flex flex-wrap gap-2">
                {overOptions.map((opt) => {
                  const isSelected =
                    selectedOver?.inningsNo === opt.inningsNo &&
                    selectedOver?.overNo === opt.overNo;
                  const disabled = opt.locked || opt.alreadyPredicted;
                  return (
                    <button
                      key={`${opt.inningsNo}-${opt.overNo}`}
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        setSelectedOver({ inningsNo: opt.inningsNo, overNo: opt.overNo })
                      }
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                        isSelected
                          ? 'border-pitch-500 bg-pitch-500/20 text-pitch-300'
                          : disabled
                          ? 'border-navy-800 bg-navy-950 text-slate-500 cursor-not-allowed'
                          : 'border-navy-600 bg-navy-800 text-slate-200 hover:border-pitch-500/60'
                      }`}
                    >
                      {opt.locked && <Lock className="h-3 w-3" aria-hidden="true" />}
                      {opt.alreadyPredicted && !opt.locked && (
                        <CheckCircle2 className="h-3 w-3 text-pitch-400" aria-hidden="true" />
                      )}
                      Over {opt.overNo}
                    </button>
                  );
                })}
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  2. Pick Runs Bucket
                </p>
                <div className="grid gap-3 sm:grid-cols-3">
                  {BUCKETS.map((bucket) => {
                    const active = selectedBucket === bucket.label;
                    return (
                      <button
                        key={bucket.label}
                        type="button"
                        disabled={!selectedOver}
                        onClick={() => setSelectedBucket(bucket.label)}
                        className={`rounded-2xl border p-4 text-left transition ${
                          active
                            ? 'border-pitch-500 bg-pitch-500/15 ring-2 ring-pitch-500/30'
                            : 'border-navy-700 bg-navy-950/70 hover:border-navy-500'
                        } disabled:opacity-50 disabled:cursor-not-allowed`}
                      >
                        <div className="font-display text-2xl font-bold text-white">
                          {bucket.label}
                        </div>
                        <div className="mt-0.5 text-xs font-semibold text-pitch-400">
                          {bucket.title}
                        </div>
                        <div className="mt-1 text-xs text-slate-400">{bucket.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="submit"
                disabled={!selectedOver || !selectedBucket || submitting}
                className="btn-primary w-full sm:w-auto"
              >
                <Target className="h-4 w-4" aria-hidden="true" />
                {submitting
                  ? 'Submitting...'
                  : selectedOver
                  ? `Lock Prediction for Over ${selectedOver.overNo}`
                  : 'All Overs Locked or Predicted'}
              </button>
            </form>
          </section>

          <section className="card p-5 space-y-4">
            <h2 className="font-display text-lg font-bold text-white">My Predictions</h2>
            {myPredictions.length === 0 ? (
              <p className="text-sm text-slate-400">
                No predictions submitted yet for this match. Pick an open over above!
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-navy-800 text-xs uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="py-2.5 pr-4">Innings / Over</th>
                      <th className="py-2.5 pr-4">Picked</th>
                      <th className="py-2.5 pr-4">Actual</th>
                      <th className="py-2.5 pr-4">Status</th>
                      <th className="py-2.5 text-right">Points</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-navy-800">
                    {myPredictions.map((pred) => (
                      <tr key={pred.id}>
                        <td className="py-3 pr-4 font-medium text-white">
                          Inn {pred.inningsNo} · Over {pred.overNo}
                        </td>
                        <td className="py-3 pr-4">
                          <span className="rounded-lg border border-navy-600 bg-navy-800 px-2.5 py-0.5 text-xs font-bold text-pitch-300">
                            {pred.bucket}
                          </span>
                        </td>
                        <td className="py-3 pr-4 text-slate-300 tabular-nums">
                          {pred.actualRuns !== null
                            ? `${pred.actualRuns} (${pred.actualBucket})`
                            : '—'}
                        </td>
                        <td className="py-3 pr-4">
                          {pred.status === 'scored' ? (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-pitch-400">
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                              Scored
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-300">
                              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                              Pending
                            </span>
                          )}
                        </td>
                        <td className="py-3 text-right font-display font-bold tabular-nums">
                          {pred.pointsAwarded === 10 ? (
                            <span className="text-pitch-400">+10</span>
                          ) : pred.pointsAwarded === 3 ? (
                            <span className="text-amber-300">+3</span>
                          ) : pred.pointsAwarded === 0 ? (
                            <span className="text-slate-500">0</span>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
