import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  MessageSquare,
  Send,
  ShieldAlert,
  Clock,
  LogIn,
  Wifi,
  WifiOff,
} from 'lucide-react';
import api, { getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useMatchSocket } from '../hooks/useMatchSocket';
import { ScoreboardSkeleton } from '../components/Skeleton';

function mergeMessages(existing, incoming) {
  const byId = new Map();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return Array.from(byId.values()).sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
}

export default function ChatPage() {
  const { user, isAuthenticated } = useAuth();

  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState(null); // { type: 'moderation'|'ratelimit'|'error', text }
  const bottomRef = useRef(null);

  // Direct WS callback guarantees ZERO dropped messages during rapid bursts or bot replies
  const handleIncomingChat = useCallback((incoming) => {
    setMessages((prev) => mergeMessages(prev, [incoming]));
  }, []);

  const { wsStatus, replayInfo } = useMatchSocket('demo', {
    onChatMessage: handleIncomingChat,
  });

  const loadMessages = useCallback(async () => {
    try {
      const res = await api.get('/api/matches/demo/chat?limit=100');
      const loaded = res.data.messages || [];
      setMessages((prev) => mergeMessages(prev, loaded));
    } catch {
      // handled gracefully without clearing already-displayed messages
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMessages();
  }, [loadMessages]);

  // Re-sync missed chat messages automatically whenever WebSocket reconnects & finishes replay
  useEffect(() => {
    if (replayInfo?.at) {
      loadMessages();
    }
  }, [replayInfo, loadMessages]);

  // Lightweight polling fallback strictly for unauthenticated guests
  useEffect(() => {
    if (isAuthenticated) return;
    const timer = setInterval(loadMessages, 5000);
    return () => clearInterval(timer);
  }, [isAuthenticated, loadMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  async function handleSend(e) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;

    setSending(true);
    setNotice(null);
    try {
      const res = await api.post('/api/matches/demo/chat', { message: text });
      const saved = res.data.message;
      setMessages((prev) => (prev.some((m) => m.id === saved.id) ? prev : [...prev, saved]));
      setDraft('');
    } catch (err) {
      const status = err?.response?.status;
      if (status === 422) {
        const reason = err?.response?.data?.details?.reason || 'Abusive content is not allowed.';
        setNotice({ type: 'moderation', text: `Blocked by moderation (HTTP 422): ${reason}` });
      } else if (status === 429) {
        setNotice({
          type: 'ratelimit',
          text: getErrorMessage(err, 'Rate limit exceeded: max 5 messages per 10 seconds.'),
        });
      } else {
        setNotice({ type: 'error', text: getErrorMessage(err, 'Failed to send message.') });
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            Live Fan Chat
          </h1>
          <p className="text-sm text-slate-400">
            Moderated real-time chat · Limit: <strong className="text-slate-200">5 msgs / 10s</strong>
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
            wsStatus === 'live'
              ? 'border-pitch-500/35 bg-pitch-500/15 text-pitch-400'
              : wsStatus === 'guest'
              ? 'border-navy-600 bg-navy-800 text-slate-300'
              : 'border-amber-500/35 bg-amber-500/10 text-amber-300'
          }`}
        >
          {wsStatus === 'live' ? (
            <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {wsStatus === 'live'
            ? 'Live WS'
            : wsStatus === 'guest'
            ? 'REST Live Sync'
            : wsStatus === 'replaying'
            ? 'Syncing Chat...'
            : 'Reconnecting...'}
        </span>
      </div>

      <div className="card flex flex-col h-[540px] overflow-hidden">
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
          {loading && <ScoreboardSkeleton />}

          {!loading && messages.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center text-center space-y-2 text-slate-400">
              <MessageSquare className="h-8 w-8 text-pitch-400/70" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-300">Be the first fan to cheer!</p>
              <p className="text-xs">Friendly cricket banter is welcome; abuse is blocked (422).</p>
            </div>
          )}

          {messages.map((msg) => {
            const mine = user?.id === msg.userId && msg.senderType !== 'bot';
            const isBot = msg.senderType === 'bot' || msg.userRole === 'bot';
            const sourceBadge =
              msg.answerSource === 'db_grounded'
                ? 'Live DB'
                : msg.answerSource === 'cricket_faq_fallback'
                ? 'Cricket FAQ'
                : msg.answerSource === 'gemini_general'
                ? 'Gemini AI'
                : msg.answerSource === 'gemini_unavailable'
                ? 'AI Busy'
                : msg.answerSource === 'greeting'
                ? 'Welcome'
                : null;
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${mine ? 'items-end' : 'items-start'} animate-fadeIn`}
              >
                <div className="mb-1 flex items-center gap-2 text-[11px] text-slate-400 px-1">
                  <span className={`font-semibold ${isBot ? 'text-sky-300' : 'text-slate-200'}`}>
                    {msg.userName}
                  </span>
                  {msg.userRole === 'admin' && (
                    <span className="rounded bg-pitch-500/20 px-1.5 py-0.2 text-[10px] font-bold uppercase text-pitch-300">
                      Admin
                    </span>
                  )}
                  {isBot && (
                    <span className="rounded bg-sky-500/20 px-1.5 py-0.2 text-[10px] font-bold uppercase text-sky-300">
                      Assistant
                    </span>
                  )}
                  {isBot && sourceBadge && (
                    <span className="rounded border border-navy-600 bg-navy-900 px-1.5 py-0.2 text-[10px] font-medium text-slate-300">
                      {sourceBadge}
                    </span>
                  )}
                  <span>
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-line ${
                    mine
                      ? 'bg-pitch-500 text-navy-950 font-medium rounded-tr-sm'
                      : isBot
                      ? 'bg-sky-950/50 text-sky-100 border border-sky-500/35 rounded-tl-sm'
                      : 'bg-navy-800 text-slate-100 border border-navy-700 rounded-tl-sm'
                  }`}
                >
                  {msg.message}
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>

        <div className="border-t border-navy-800 bg-navy-950/70 p-3 sm:p-4 space-y-2.5">
          {notice && (
            <div
              role="alert"
              className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
                notice.type === 'moderation'
                  ? 'border-red-500/40 bg-red-950/40 text-red-300'
                  : notice.type === 'ratelimit'
                  ? 'border-amber-500/40 bg-amber-950/40 text-amber-300'
                  : 'border-red-500/30 bg-red-950/30 text-red-300'
              }`}
            >
              {notice.type === 'ratelimit' ? (
                <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{notice.text}</span>
            </div>
          )}

          {isAuthenticated ? (
            <form onSubmit={handleSend} className="flex items-center gap-2">
              <div className="relative flex-1">
                <input
                  type="text"
                  maxLength={500}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Cheer for your team..."
                  aria-label="Chat message"
                  className="input-field pr-14"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-slate-500 tabular-nums">
                  {draft.length}/500
                </span>
              </div>
              <button
                type="submit"
                disabled={sending || !draft.trim()}
                className="btn-primary shrink-0"
                aria-label="Send message"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Send</span>
              </button>
            </form>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-slate-400">Sign in to join the live fan chat.</p>
              <Link to="/login" className="btn-primary !py-1.5 !px-3 !text-xs">
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                Sign In
              </Link>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
