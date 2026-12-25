const { WebSocketServer, WebSocket } = require('ws');
const { resolveUserFromToken } = require('../middleware/auth');
const simulatorService = require('../services/simulator.service');
const matchService = require('../services/match.service');
const logger = require('../utils/logger');

function safeSend(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function rejectUpgrade(socket, statusCode, message) {
  const statusText = statusCode === 401 ? 'Unauthorized' : statusCode === 404 ? 'Not Found' : 'Bad Request';
  socket.write(
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
      'Content-Type: application/json\r\n' +
      'Connection: close\r\n' +
      '\r\n' +
      JSON.stringify({ error: message })
  );
  socket.destroy();
}

function parseToken(req, urlObj) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const queryToken = urlObj.searchParams.get('token');
  return queryToken ? queryToken.trim() : null;
}

/**
 * Attaches the native `ws` server at path `/ws?matchId=:id&since=:seq`.
 * Guarantees ordered, lossless, duplicate-free replay across reconnects:
 *   1. Authenticate user on HTTP upgrade.
 *   2. Subscribe to live events immediately and buffer incoming events.
 *   3. Fetch all persisted balls with seq > since from PostgreSQL.
 *   4. Replay stored balls in ascending seq order.
 *   5. Drain buffered live events in ascending seq order, dropping seq <= lastSentSeq.
 *   6. Transition client to live mode and continue streaming (strictly seq > lastSentSeq).
 */
function attachWebSocketServer(httpServer) {
  const wss = new WebSocketServer({ noServer: true });
  const rooms = new Map(); // matchId -> Set<clientState>

  function getRoom(matchId) {
    if (!rooms.has(matchId)) {
      rooms.set(matchId, new Set());
    }
    return rooms.get(matchId);
  }

  function removeClient(client) {
    const room = rooms.get(client.matchId);
    if (room) {
      room.delete(client);
      if (room.size === 0) rooms.delete(client.matchId);
    }
  }

  function deliverLiveEvent(client, event) {
    if (client.ws.readyState !== WebSocket.OPEN) return;

    if (event.type === 'match_reset') {
      client.lastSentSeq = 0;
      safeSend(client.ws, event);
      return;
    }

    if (event.type === 'ball') {
      if (event.seq <= client.lastSentSeq) {
        return; // Drop duplicates guaranteed
      }
      client.lastSentSeq = event.seq;
      safeSend(client.ws, event);
      return;
    }

    safeSend(client.ws, event);
  }

  // Subscribe to committed domain events emitted by simulator / chat / AI commentary
  const unsubscribeEvents = simulatorService.subscribeEvents((event) => {
    const room = rooms.get(event.matchId);
    if (!room || room.size === 0) return;

    for (const client of room) {
      if (client.state === 'replaying') {
        client.buffer.push(event);
      } else {
        deliverLiveEvent(client, event);
      }
    }
  });

  httpServer.on('upgrade', async (req, socket, head) => {
    let urlObj;
    try {
      urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      return rejectUpgrade(socket, 400, 'Invalid WebSocket URL.');
    }

    if (urlObj.pathname !== '/ws') {
      return rejectUpgrade(socket, 404, 'WebSocket path not found. Use /ws?matchId=:id&since=:seq');
    }

    // Step 1: Authenticate user
    const token = parseToken(req, urlObj);
    if (!token) {
      return rejectUpgrade(socket, 401, 'Authentication token required.');
    }

    let user;
    try {
      user = await resolveUserFromToken(token);
    } catch {
      return rejectUpgrade(socket, 401, 'Invalid or expired authentication token.');
    }

    const matchId = (urlObj.searchParams.get('matchId') || 'demo').trim();
    const rawSince = urlObj.searchParams.get('since');
    const sinceSeq =
      rawSince !== null && rawSince !== '' && Number.isInteger(Number(rawSince)) && Number(rawSince) >= 0
        ? Math.floor(Number(rawSince))
        : 0;

    let match;
    try {
      match = await matchService.getMatchById(matchId);
    } catch {
      return rejectUpgrade(socket, 404, `Match '${matchId}' not found.`);
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, { user, matchId, sinceSeq, match });
    });
  });

  wss.on('connection', async (ws, { user, matchId, sinceSeq, match }) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    // Step 2: Subscribe immediately and buffer any live events arriving during DB replay query!
    const client = {
      ws,
      user,
      matchId,
      state: 'replaying',
      buffer: [],
      lastSentSeq: sinceSeq,
    };
    getRoom(matchId).add(client);

    ws.on('close', () => removeClient(client));
    ws.on('error', () => removeClient(client));

    logger.info('WebSocket client connected', { matchId, sinceSeq, userId: user.id });

    try {
      safeSend(ws, {
        type: 'replay_start',
        matchId,
        since: sinceSeq,
        match,
      });

      // Step 3: Fetch every stored ball with seq > since from PostgreSQL
      const missedBalls = await simulatorService.getBallsSince(matchId, sinceSeq);

      // Step 4: Send missing balls in ascending sequence order
      for (const ball of missedBalls) {
        if (ws.readyState !== WebSocket.OPEN) break;
        if (ball.seq > client.lastSentSeq) {
          client.lastSentSeq = ball.seq;
          safeSend(ws, {
            type: 'ball',
            seq: ball.seq,
            matchId,
            replayed: true,
            ball,
          });
        }
      }

      // Step 5: Flush buffered live events in ascending order, deduplicating seq <= lastSentSeq
      let flushedCount = 0;
      const bufferedBalls = [];
      const bufferedOthers = [];

      for (const ev of client.buffer) {
        if (ev.type === 'ball') {
          bufferedBalls.push(ev);
        } else {
          bufferedOthers.push(ev);
        }
      }
      client.buffer = [];

      // If a match_reset happened during replay, deliver it first so subsequent balls aren't dropped
      for (const ev of bufferedOthers) {
        if (ev.type === 'match_reset') {
          deliverLiveEvent(client, ev);
        }
      }

      bufferedBalls.sort((a, b) => a.seq - b.seq);
      for (const ev of bufferedBalls) {
        if (ev.seq > client.lastSentSeq) {
          client.lastSentSeq = ev.seq;
          safeSend(ws, ev);
          flushedCount += 1;
        }
      }

      for (const ev of bufferedOthers) {
        if (ev.type !== 'match_reset') {
          deliverLiveEvent(client, ev);
        }
      }

      // Step 6: Transition to live broadcasting right after sending replay_complete
      // so replay_complete strictly separates replayed/buffered events from live ones.
      const latestMatch = await matchService.getMatchById(matchId);

      // Flush anything that arrived while fetching latestMatch
      if (client.buffer.length > 0) {
        const lateBalls = client.buffer
          .filter((ev) => ev.type === 'ball')
          .sort((a, b) => a.seq - b.seq);
        const lateOthers = client.buffer.filter((ev) => ev.type !== 'ball');
        client.buffer = [];
        for (const ev of lateOthers) {
          deliverLiveEvent(client, ev);
        }
        for (const ev of lateBalls) {
          if (ev.seq > client.lastSentSeq) {
            client.lastSentSeq = ev.seq;
            safeSend(ws, ev);
            flushedCount += 1;
          }
        }
      }

      client.state = 'live';

      safeSend(ws, {
        type: 'replay_complete',
        matchId,
        since: sinceSeq,
        replayedCount: missedBalls.length,
        flushedCount,
        lastSeq: client.lastSentSeq,
        match: latestMatch,
      });
    } catch (err) {
      logger.error('WebSocket replay failed', { matchId, message: err.message });
      safeSend(ws, { type: 'error', error: 'Failed to replay match events.' });
      ws.close(1011, 'Replay failed');
      removeClient(client);
    }
  });

  // Heartbeat keep-alive
  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  if (heartbeatTimer.unref) heartbeatTimer.unref();

  function getConnectedCount(matchId) {
    if (matchId) return rooms.get(matchId)?.size || 0;
    let total = 0;
    for (const room of rooms.values()) total += room.size;
    return total;
  }

  function close() {
    clearInterval(heartbeatTimer);
    unsubscribeEvents();
    for (const ws of wss.clients) {
      ws.close(1001, 'Server shutting down');
    }
    wss.close();
    rooms.clear();
  }

  return { wss, getConnectedCount, close };
}

module.exports = { attachWebSocketServer };
