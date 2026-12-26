import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Sparkles,
  Send,
  ShieldCheck,
  ShieldAlert,
  LogIn,
  Database,
  CornerDownRight,
  AlertTriangle,
  Wand2,
} from 'lucide-react';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EmptyState } from '../components/StateViews';
import { ScoreboardSkeleton } from '../components/Skeleton';

const QUICK_QUESTIONS = [
  'Who is the best player?',
  'Explain the last five balls.',
  'What happened in the last over?',
  'How many sixes might be hit in the next over?',
  'Is India playing well?',
  'Who is the current top scorer?',
  'What is cricket?',
  'What is the weather in Bengaluru?',
];

export default function AskAIPage() {
  const { isAuthenticated } = useAuth();
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [error, setError] = useState('');
  const [history, setHistory] = useState([]);
  const [replyTo, setReplyTo] = useState(null); // { questionId, question }

  const loadHistory = useCallback(async () => {
    if (!isAuthenticated) {
      setLoadingHistory(false);
      return;
    }
    try {
      const res = await api.get('/api/matches/demo/ask/history?limit=50');
      setHistory((res.data.history || []).reverse());
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load previous Q&A history.'));
    } finally {
      setLoadingHistory(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  async function submitQuestion(qText, parentId = null) {
    const clean = String(qText || '').trim();
    if (!clean) return;
    setAsking(true);
    setError('');
    try {
      const payload = { question: clean };
      if (parentId) payload.parentQuestionId = parentId;
      const res = await api.post('/api/matches/demo/ask', payload);
      setHistory((prev) => [res.data, ...prev]);
      setQuestion('');
      setReplyTo(null);
    } catch (err) {
      setError(getErrorMessage(err, 'Could not get an answer right now.'));
    } finally {
      setAsking(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    submitQuestion(question, replyTo?.questionId || null);
  }

  function renderBadge(item) {
    if (item.refused || item.status === 'refused') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
          <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
          Unsupported · Refused
        </span>
      );
    }
    if (item.status === 'unavailable') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-950/30 px-2.5 py-0.5 text-[11px] font-semibold text-red-300">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
          Gemini Unavailable · Saved
        </span>
      );
    }
    if (item.isPrediction) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/40 bg-violet-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-violet-300">
          <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
          {item.source === 'gemini_prediction' ? 'Gemini Prediction' : 'Prediction (DB Fallback)'}
        </span>
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
          item.source === 'cricket_faq_fallback'
            ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
            : 'border-pitch-500/35 bg-pitch-500/10 text-pitch-300'
        }`}
      >
        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
        {item.source === 'gemini_grounded'
          ? 'Gemini AI · Live DB'
          : item.source === 'gemini_general'
          ? 'Gemini AI'
          : item.source === 'cricket_faq_fallback'
          ? 'Cricket FAQ Fallback'
          : 'Live DB'}
      </span>
    );
  }

  if (!isAuthenticated) {
    return (
      <EmptyState
        icon={Sparkles}
        title="Sign in to ask the Match AI"
        message="Ask live match questions, follow-ups, predictions, or general cricket questions. Your conversation history is saved privately per account."
        action={
          <Link to="/login" className="btn-primary">
            <LogIn className="h-4 w-4" aria-hidden="true" />
            Sign In to Ask AI
          </Link>
        }
      />
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-pitch-400">
          <Database className="h-3.5 w-3.5" aria-hidden="true" />
          PostgreSQL-Backed Q&amp;A History
        </div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
          Ask the Match AI
        </h1>
        <p className="text-sm text-slate-400">
          Ask any question — live match stats come strictly from PostgreSQL, predictions are
          explicitly labelled, and your conversation history persists across refreshes.
        </p>
      </div>

      <section className="card p-5 space-y-4">
        {replyTo && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-pitch-500/30 bg-pitch-500/10 px-3 py-2 text-xs text-pitch-300">
            <span className="inline-flex items-center gap-1.5 truncate">
              <CornerDownRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Follow-up to: <strong className="truncate">{replyTo.question}</strong>
            </span>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              className="text-slate-300 hover:text-white font-semibold shrink-0"
            >
              Cancel
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={500}
            placeholder={
              replyTo
                ? 'Ask a follow-up (e.g., How many balls has he faced?)'
                : 'Ask anything about the match, predictions, or cricket...'
            }
            aria-label="Ask a question about the match"
            className="input-field flex-1"
          />
          <button
            type="submit"
            disabled={asking || question.trim().length < 3}
            className="btn-primary shrink-0"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            {asking ? 'Analyzing...' : 'Ask AI'}
          </button>
        </form>

        <div className="flex flex-wrap gap-2">
          {QUICK_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={asking}
              onClick={() => submitQuestion(q, null)}
              className="rounded-full border border-navy-600 bg-navy-800/80 px-3 py-1 text-xs text-slate-200 transition hover:border-pitch-500/60 hover:text-pitch-300 disabled:opacity-50"
            >
              {q}
            </button>
          ))}
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-950/30 px-3.5 py-2.5 text-sm text-red-300"
          >
            {error}
          </div>
        )}
      </section>

      {loadingHistory && <ScoreboardSkeleton />}

      {!loadingHistory && history.length === 0 ? (
        <EmptyState
          icon={Sparkles}
          title="No questions yet"
          message="Ask any custom question or click a starter chip above. Every question and answer is saved to PostgreSQL for your account."
        />
      ) : (
        <div className="space-y-4">
          {history.map((item) => (
            <article
              key={item.questionId}
              className={`card p-5 space-y-3 animate-fadeIn ${
                item.refused
                  ? 'border-amber-500/30 bg-amber-950/10'
                  : item.isPrediction
                  ? 'border-violet-500/30'
                  : item.status === 'unavailable'
                  ? 'border-red-500/25'
                  : 'border-pitch-500/25'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5">
                  {item.parentQuestionId && (
                    <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-pitch-400 font-semibold">
                      <CornerDownRight className="h-3 w-3" aria-hidden="true" />
                      Follow-up question
                    </span>
                  )}
                  <p className="font-semibold text-white text-sm">{item.question}</p>
                </div>
                {renderBadge(item)}
              </div>

              <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-line">{item.answer}</p>

              <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-400">
                <span className="font-mono text-pitch-400">seq #{item.snapshotSeq}</span>
                {Array.isArray(item.citedStats) &&
                  item.citedStats.map((stat, idx) => (
                    <span
                      key={idx}
                      className="rounded-lg border border-navy-700 bg-navy-950 px-2 py-0.5 text-slate-300"
                    >
                      {stat}
                    </span>
                  ))}
                <button
                  type="button"
                  onClick={() => setReplyTo({ questionId: item.questionId, question: item.question })}
                  className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-pitch-400 hover:text-pitch-300"
                >
                  <CornerDownRight className="h-3.5 w-3.5" aria-hidden="true" />
                  Follow up
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
