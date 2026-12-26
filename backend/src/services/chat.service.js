const crypto = require('crypto');
const db = require('../db');
const HttpError = require('../utils/httpError');
const { moderateMessage } = require('./moderation.service');
const simulatorService = require('./simulator.service');
const { maybeReplyToFanMessage } = require('./chatBot.service');

const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10_000;

// Sliding window timestamps per userId (prevents spam even across blocked/approved attempts)
const userMessageWindows = new Map();

function enforceRateLimit(userId, now = Date.now()) {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const timestamps = (userMessageWindows.get(userId) || []).filter((ts) => ts > cutoff);

  if (timestamps.length >= RATE_LIMIT_MAX) {
    const oldestInWindow = timestamps[0];
    const retryAfterMs = Math.max(100, oldestInWindow + RATE_LIMIT_WINDOW_MS - now);
    userMessageWindows.set(userId, timestamps);
    throw new HttpError(
      429,
      `Rate limit exceeded: max ${RATE_LIMIT_MAX} messages per 10 seconds.`,
      { retryAfterSeconds: Math.ceil(retryAfterMs / 1000) }
    );
  }

  timestamps.push(now);
  userMessageWindows.set(userId, timestamps);
}

function resetRateLimitsForTest() {
  userMessageWindows.clear();
}

function serializeMessage(row) {
  const senderType = row.sender_type || 'fan';
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    userRole: senderType === 'bot' ? 'bot' : row.user_role,
    senderType,
    replyToId: row.reply_to_id || null,
    answerSource: row.answer_source || null,
    message: row.message,
    moderationStatus: row.moderation_status,
    createdAt: row.created_at,
  };
}

async function listApprovedMessages(matchId, limit = 100) {
  const matchCheck = await db.query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchCheck.rows.length === 0) {
    throw new HttpError(404, `Match '${matchId}' not found.`);
  }

  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
  const res = await db.query(
    `SELECT c.id, c.match_id, c.user_id, u.name AS user_name, u.role AS user_role,
            c.message, c.moderation_status, c.sender_type, c.reply_to_id, c.answer_source, c.created_at
     FROM chat_messages c
     INNER JOIN users u ON u.id = c.user_id
     WHERE c.match_id = $1 AND c.moderation_status = 'approved'
     ORDER BY c.created_at DESC
     LIMIT $2`,
    [matchId, safeLimit]
  );

  return res.rows.reverse().map(serializeMessage);
}

async function postChatMessage({ matchId, user, message }) {
  const cleanMessage = String(message || '').trim();
  if (!cleanMessage) {
    throw new HttpError(400, 'Message cannot be empty.');
  }

  const matchCheck = await db.query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchCheck.rows.length === 0) {
    throw new HttpError(404, `Match '${matchId}' not found.`);
  }

  // 1. Enforce exact 5 messages per user per 10 seconds sliding window
  enforceRateLimit(user.id);

  // 2. AI + deterministic safety moderation
  const verdict = await moderateMessage(cleanMessage);
  const messageId = crypto.randomUUID();

  if (verdict.blocked) {
    await db.query(
      `INSERT INTO chat_messages (
         id, match_id, user_id, message, moderation_status, moderation_reason, sender_type
       ) VALUES ($1, $2, $3, $4, 'blocked', $5, 'fan')`,
      [messageId, matchId, user.id, cleanMessage, verdict.reason]
    );
    throw new HttpError(422, 'Message blocked by moderation.', {
      reason: verdict.reason,
      source: verdict.source,
    });
  }

  // 3. Persist approved message and broadcast via WebSocket IMMEDIATELY
  const insertRes = await db.query(
    `INSERT INTO chat_messages (id, match_id, user_id, message, moderation_status, sender_type)
     VALUES ($1, $2, $3, $4, 'approved', 'fan')
     RETURNING id, match_id, user_id, message, moderation_status, sender_type, reply_to_id, answer_source, created_at`,
    [messageId, matchId, user.id, cleanMessage]
  );

  const chatEventPayload = serializeMessage({
    ...insertRes.rows[0],
    user_name: user.name,
    user_role: user.role,
  });

  simulatorService.emitEvent({
    type: 'chat',
    matchId,
    message: chatEventPayload,
  });

  // 4. Fire non-blocking cricket assistant reply asynchronously (greetings & cricket questions only)
  setImmediate(() => {
    maybeReplyToFanMessage({ matchId, fanMessageRow: chatEventPayload }).catch(() => {});
  });

  return chatEventPayload;
}

module.exports = {
  RATE_LIMIT_MAX,
  RATE_LIMIT_WINDOW_MS,
  enforceRateLimit,
  resetRateLimitsForTest,
  listApprovedMessages,
  postChatMessage,
};
