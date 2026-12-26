import { useCallback, useEffect, useRef, useState } from 'react';
import api, { API_BASE_URL, getErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';

const WS_BASE_URL = (
  import.meta.env.VITE_WS_BASE_URL ||
  API_BASE_URL.replace(/^http/i, (m) => (m.toLowerCase() === 'https' ? 'wss' : 'ws'))
).replace(/\/+$/, '');

function mergeBallsSorted(existing, incomingList) {
  const map = new Map();
  for (const b of existing) {
    map.set(Number(b.seq), b);
  }
  for (const b of incomingList) {
    map.set(Number(b.seq), b);
  }
  return Array.from(map.values()).sort((a, b) => Number(a.seq) - Number(b.seq));
}

/**
 * Real-time match state hook combining:
 * - Initial REST snapshot (GET /api/matches/:id & GET /api/matches/:id/balls?since=0)
 * - Native browser WebSocket streaming (WS /ws?matchId=:id&since=:seq&token=...) when authenticated
 * - Guaranteed duplicate-free, ascending-seq reconnect replay preserving lastSeqRef
 */
export function useMatchSocket(matchId = 'demo', options = {}) {
  const { token, isAuthenticated } = useAuth();
  const onChatMessageRef = useRef(options.onChatMessage);
  onChatMessageRef.current = options.onChatMessage;

  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [wsStatus, setWsStatus] = useState('disconnected'); // connecting | replaying | live | disconnected | guest
  const [replayInfo, setReplayInfo] = useState(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [predictionsVersion, setPredictionsVersion] = useState(0);
  const [latestChatMessage, setLatestChatMessage] = useState(null);

  const lastSeqRef = useRef(0);
  const wsRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const retryCountRef = useRef(0);
  const unmountedRef = useRef(false);

  const fetchSnapshot = useCallback(async () => {
    try {
      setError('');
      const [matchRes, ballsRes] = await Promise.all([
        api.get(`/api/matches/${matchId}`),
        api.get(`/api/matches/${matchId}/balls?since=0`),
      ]);
      if (unmountedRef.current) return;

      const loadedMatch = matchRes.data.match;
      const loadedBalls = ballsRes.data.balls || [];
      setMatch(loadedMatch);
      setBalls(loadedBalls);
      const maxSeq =
        loadedBalls.length > 0 ? Number(loadedBalls[loadedBalls.length - 1].seq) : 0;
      lastSeqRef.current = maxSeq;
      setLastUpdatedAt(new Date());
    } catch (err) {
      if (!unmountedRef.current) {
        setError(getErrorMessage(err, 'Failed to load live match data.'));
      }
    } finally {
      if (!unmountedRef.current) {
        setLoading(false);
      }
    }
  }, [matchId]);

  const clearReconnectTimer = () => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  };

  const connectWs = useCallback(() => {
    clearReconnectTimer();
    if (!isAuthenticated || !token || unmountedRef.current) {
      setWsStatus('guest');
      return;
    }

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
    }

    const since = lastSeqRef.current || 0;
    const url = `${WS_BASE_URL}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}&token=${encodeURIComponent(token)}`;
    setWsStatus('connecting');

    const socket = new WebSocket(url);
    wsRef.current = socket;

    socket.onopen = () => {
      retryCountRef.current = 0;
      setWsStatus('replaying');
    };

    socket.onmessage = (event) => {
      if (unmountedRef.current) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'replay_start') {
        setWsStatus('replaying');
        if (msg.match) setMatch(msg.match);
        return;
      }

      if (msg.type === 'ball' && msg.ball) {
        const seq = Number(msg.seq ?? msg.ball.seq);
        if (seq > lastSeqRef.current) {
          lastSeqRef.current = seq;
        }
        setBalls((prev) => mergeBallsSorted(prev, [msg.ball]));
        if (msg.match) {
          setMatch(msg.match);
        }
        setLastUpdatedAt(new Date());
        return;
      }

      if (msg.type === 'replay_complete') {
        if (msg.match) setMatch(msg.match);
        if (typeof msg.lastSeq === 'number' && msg.lastSeq > lastSeqRef.current) {
          lastSeqRef.current = msg.lastSeq;
        }
        setReplayInfo({
          since: msg.since,
          replayedCount: msg.replayedCount,
          flushedCount: msg.flushedCount,
          at: new Date(),
        });
        setWsStatus('live');
        setLastUpdatedAt(new Date());
        return;
      }

      if (msg.type === 'match_reset') {
        lastSeqRef.current = 0;
        setBalls([]);
        setPredictionsVersion((v) => v + 1);
        if (msg.match) setMatch(msg.match);
        setLastUpdatedAt(new Date());
        return;
      }

      if (msg.type === 'predictions_scored') {
        setPredictionsVersion((v) => v + 1);
        return;
      }

      if (msg.type === 'chat' && msg.message) {
        if (typeof onChatMessageRef.current === 'function') {
          onChatMessageRef.current(msg.message);
        }
        setLatestChatMessage(msg.message);
        return;
      }

      if (msg.type === 'commentary' && msg.ballId) {
        setBalls((prev) =>
          prev.map((b) =>
            b.id === msg.ballId
              ? { ...b, aiCommentary: msg.aiCommentary, aiStatus: msg.aiStatus || 'generated' }
              : b
          )
        );
      }
    };

    socket.onerror = () => {
      if (!unmountedRef.current) {
        setWsStatus('disconnected');
      }
    };

    socket.onclose = () => {
      if (unmountedRef.current || wsRef.current !== socket) return;
      setWsStatus('disconnected');

      // Exponential backoff reconnect preserving lastSeqRef so zero balls are missed!
      const delay = Math.min(10000, 1000 * 2 ** retryCountRef.current);
      retryCountRef.current += 1;
      reconnectTimerRef.current = setTimeout(() => {
        if (!unmountedRef.current) connectWs();
      }, delay);
    };
  }, [isAuthenticated, token, matchId]);

  useEffect(() => {
    unmountedRef.current = false;
    setLoading(true);
    fetchSnapshot().then(() => {
      if (!unmountedRef.current) connectWs();
    });

    return () => {
      unmountedRef.current = true;
      clearReconnectTimer();
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
    };
  }, [fetchSnapshot, connectWs]);

  // Lightweight REST poll fallback strictly for unauthenticated guests
  useEffect(() => {
    if (isAuthenticated) return;
    const timer = setInterval(fetchSnapshot, 4000);
    return () => clearInterval(timer);
  }, [isAuthenticated, fetchSnapshot]);

  const reconnectNow = useCallback(() => {
    retryCountRef.current = 0;
    connectWs();
  }, [connectWs]);

  const refresh = useCallback(async () => {
    await fetchSnapshot();
    if (isAuthenticated) reconnectNow();
  }, [fetchSnapshot, isAuthenticated, reconnectNow]);

  return {
    match,
    balls,
    loading,
    error,
    wsStatus,
    replayInfo,
    lastSeq: lastSeqRef.current,
    lastUpdatedAt,
    predictionsVersion,
    latestChatMessage,
    refresh,
    reconnectNow,
  };
}
