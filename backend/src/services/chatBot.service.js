const crypto = require('crypto');
const bcrypt = require('bcrypt');
const db = require('../db');
const env = require('../config/env');
const logger = require('../utils/logger');
const cricketKnowledge = require('./cricketKnowledge.service');
const matchStatsService = require('./matchStats.service');
const geminiService = require('./gemini.service');
const simulatorService = require('./simulator.service');

const BOT_EMAIL = 'bot@krikbuzz.internal';
let cachedBotUser = null;
const processedReplyIds = new Set(); // In-memory fast dedupe backed by DB UNIQUE index on reply_to_id

/**
 * Ensures the internal non-login assistant user row exists (natural Indian display name).
 * Password is a random unguessable secret never exposed or reusable for login.
 */
async function ensureBotUser() {
  if (cachedBotUser) return cachedBotUser;

  const existing = await db.query(
    'SELECT id, name, email, role FROM users WHERE email = $1',
    [BOT_EMAIL]
  );
  if (existing.rows.length > 0) {
    cachedBotUser = existing.rows[0];
    return cachedBotUser;
  }

  const id = crypto.randomUUID();
  const randomHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), env.isTest ? 4 : 10);
  const botName = process.env.CHAT_BOT_NAME || env.chatBotName || 'Aarav · Krikbuzz';

  try {
    const inserted = await db.query(
      `INSERT INTO users (id, name, email, password_hash, role)
       VALUES ($1, $2, $3, $4, 'fan')
       RETURNING id, name, email, role`,
      [id, botName, BOT_EMAIL, randomHash]
    );
    cachedBotUser = inserted.rows[0];
  } catch (err) {
    if (err.code === '23505') {
      const retry = await db.query('SELECT id, name, email, role FROM users WHERE email = $1', [
        BOT_EMAIL,
      ]);
      cachedBotUser = retry.rows[0];
    } else {
      throw err;
    }
  }
  return cachedBotUser;
}

function resetBotStateForTest() {
  cachedBotUser = null;
  processedReplyIds.clear();
}

/**
 * Decides whether a fan chat message merits an automatic assistant reply.
 * Avoids spamming casual cheer statements ("Go India!", "What a cover drive by Kohli!").
 */
function shouldBotReply(messageText) {
  const raw = String(messageText || '').trim();
  if (!raw) return { reply: false, intent: null };

  if (cricketKnowledge.isGreeting(raw)) {
    return { reply: true, intent: 'greeting' };
  }

  const normalized = cricketKnowledge.normalizeText(raw);
  const isExclamationCheer = /^what\s+(?:a|an)\b/i.test(normalized) && !raw.includes('?');
  const isDirectQuestion =
    raw.includes('?') ||
    (!isExclamationCheer &&
      /^(what|who|how|why|when|where|which|explain|define|is|are|can|tell me)\b/i.test(
        normalized
      ));
  const mentionsBot = /\b(krikbuzz|bot|aarav|assistant)\b/i.test(normalized);
  const isFanChatBanter = /\b(biggest fan|who do you support|favourite|favorite)\b/i.test(normalized);

  // Only reply to greetings, explicit bot mentions, or actual cricket questions/banter (avoid spamming fan cheers!)
  if (
    mentionsBot ||
    (isDirectQuestion &&
      (isFanChatBanter ||
        cricketKnowledge.isCricketTopic(raw) ||
        /\b(score|captain|batsman|bowler|most runs|top scorer|best player|best bowler|favourite|six|four|lbw|wide|no ball|cricket)\b/i.test(
          normalized
        )))
  ) {
    return { reply: true, intent: 'question' };
  }

  return { reply: false, intent: null };
}

/**
 * Generates a grounded, accurate chat reply (greeting / live DB / Cricket FAQ / Gemini).
 * Never invents live statistics and clearly tags source.
 */
async function buildBotReply(matchId, fanMessage, intent) {
  if (intent === 'greeting') {
    return {
      text: cricketKnowledge.pickGreetingReply(),
      source: 'greeting',
    };
  }

  const normalized = cricketKnowledge.normalizeText(fanMessage);

  // 1. Check live match questions FIRST using verified PostgreSQL stats (never invents stats!)
  const isLiveStatQuery =
    /\b(current score|live score|score|runs|wickets|overs|run rate|crr|rrr|target|extras|wides|no ball|last ball|last five|last 5|last over|most runs|top scorer|best player|best bowler|who is batting|who is bowling|is india playing well|is australia playing well)\b/i.test(
      normalized
    ) && !/\b(what is a|what is an|explain|rule|what is cricket|captain of india|best batsman|favourite)\b/i.test(normalized);

  if (isLiveStatQuery) {
    const stats = await matchStatsService.getVerifiedMatchStats(matchId);
    const inn = stats.innings.find((i) => i.inningsNo === stats.match.currentInningsNo) || stats.innings[0];

    if (/(best bowler)/.test(normalized)) {
      const topBowl = stats.bowlers[0];
      const liveText =
        topBowl && (topBowl.wickets > 0 || topBowl.overs !== '0.0')
          ? ` In this live match, ${topBowl.bowler} leads with ${topBowl.wickets}/${topBowl.runsConceded} (${topBowl.overs} ov).`
          : '';
      return {
        text: `Best bowler is subjective — legends include Muralitharan, Warne, Wasim Akram, McGrath, Steyn, and modern stars like Jasprit Bumrah & Pat Cummins.${liveText}`,
        source: topBowl && (topBowl.wickets > 0 || topBowl.overs !== '0.0') ? 'db_grounded' : 'cricket_faq_fallback',
      };
    }

    if (/(best player)/.test(normalized)) {
      const topBat = stats.batters[0];
      const liveText = topBat
        ? ` In this live match, ${topBat.batter} leads with ${topBat.runs} runs (${topBat.ballsFaced} balls).`
        : '';
      return {
        text: `Best player is subjective across formats (Bradman, Sachin, Kohli, Dhoni, Bumrah).${liveText}`,
        source: topBat ? 'db_grounded' : 'cricket_faq_fallback',
      };
    }

    if (/(most runs|top scorer)/.test(normalized)) {
      const topBat = stats.batters[0];
      if (!topBat) {
        return {
          text: 'No runs have been scored yet in this match — stay tuned for the first delivery!',
          source: 'db_grounded',
        };
      }
      const sr = topBat.ballsFaced > 0 ? ((topBat.runs / topBat.ballsFaced) * 100).toFixed(1) : '0.0';
      return {
        text: `Live stats: ${topBat.batter} leads with ${topBat.runs} runs off ${topBat.ballsFaced} balls (${topBat.fours} fours, ${topBat.sixes} sixes, SR ${sr}).`,
        source: 'db_grounded',
      };
    }

    if (/(who is batting|striker|crease)/.test(normalized) && inn) {
      return {
        text: `Currently at the crease for ${inn.battingTeam}: ${inn.striker}* and ${inn.nonStriker} (${inn.runs}/${inn.wickets} in ${inn.overs} ov).`,
        source: 'db_grounded',
      };
    }

    if (/(who is bowling|bowler)/.test(normalized) && inn) {
      return {
        text: `Current bowler: ${inn.bowler} (${inn.battingTeam} ${inn.runs}/${inn.wickets} in ${inn.overs} ov).`,
        source: 'db_grounded',
      };
    }

    if (/(last over|previous over)/.test(normalized) && stats.oversBreakdown.length > 0) {
      const ov = stats.oversBreakdown[stats.oversBreakdown.length - 1];
      return {
        text: `Latest over (Inn ${ov.inningsNo}, Over ${ov.overNo}): ${ov.runs} runs, ${ov.wickets} wicket${ov.wickets === 1 ? '' : 's'}, ${ov.extras} extras.`,
        source: 'db_grounded',
      };
    }

    if (/(last five|last 5|last ball|recent)/.test(normalized) && stats.recentBalls.length > 0) {
      const latest = stats.recentBalls[stats.recentBalls.length - 1];
      return {
        text: `Latest ball (#${latest.seq}, Ov ${latest.over}): ${latest.description} [${latest.teamScoreAfter}]`,
        source: 'db_grounded',
      };
    }

    if (/(extras|wide|no ball)/.test(normalized) && inn) {
      return {
        text: `Innings ${inn.inningsNo} extras: ${inn.extras} total (${inn.wides} wides, ${inn.noBalls} no-balls, ${inn.byes} byes, ${inn.legByes} leg byes).`,
        source: 'db_grounded',
      };
    }

    if (inn) {
      return {
        text: `Live score: ${inn.battingTeam} ${inn.runs}/${inn.wickets} (${inn.overs} ov, CRR ${inn.runRate}).${
          inn.target ? ` Target ${inn.target} (need ${inn.runsNeeded} off ${inn.ballsRemaining} balls).` : ''
        }`,
        source: 'db_grounded',
      };
    }
  }

  // 2. Fast, zero-quota cricket FAQ match (handles spelling mistakes & common questions cleanly!)
  const faq = cricketKnowledge.lookupCricketFaq(fanMessage);
  if (faq.matched) {
    // Prefer live Gemini only if explicitly NOT in 429 cooldown? No — instant FAQ prevents wasting
    // daily Gemini quota on repetitive chat questions while staying 100% honest with source='cricket_faq_fallback'!
    return {
      text: faq.answer,
      source: 'cricket_faq_fallback',
    };
  }

  // 3. Unmatched cricket question: consult Gemini (cached & rate-limit protected)
  if (cricketKnowledge.isCricketTopic(fanMessage)) {
    const aiRes = await geminiService.askGeminiQuestion({
      question: fanMessage,
      questionType: 'general',
    });
    if (aiRes.ok && aiRes.answer) {
      return {
        text: aiRes.answer,
        source: aiRes.source || 'gemini_general',
      };
    }
    return {
      text: 'Gemini AI is temporarily unavailable (rate limit reached), so I couldn\'t fetch an AI answer for that specific question. Try asking about the live score, top scorer, LBW, a six, wide, no-ball, or cricket formats!',
      source: 'gemini_unavailable',
    };
  }

  return null;
}

/**
 * Generates, stores (deduped via DB UNIQUE reply_to_id), and broadcasts one bot reply
 * strictly asynchronously so fan messages are NEVER delayed.
 */
async function maybeReplyToFanMessage({ matchId, fanMessageRow }) {
  const enabled = process.env.CHAT_BOT_ENABLED !== 'false' && env.chatBotEnabled;
  if (!enabled) return null;
  if (!fanMessageRow || fanMessageRow.senderType === 'bot') return null;

  if (processedReplyIds.has(fanMessageRow.id)) return null;

  const decision = shouldBotReply(fanMessageRow.message);
  if (!decision.reply) return null;

  processedReplyIds.add(fanMessageRow.id);
  // Keep in-memory dedupe set bounded
  if (processedReplyIds.size > 500) {
    const first = processedReplyIds.values().next().value;
    if (first) processedReplyIds.delete(first);
  }

  try {
    const reply = await buildBotReply(matchId, fanMessageRow.message, decision.intent);
    if (!reply || !reply.text) return null;

    const botUser = await ensureBotUser();
    const botMsgId = crypto.randomUUID();

    // DB UNIQUE partial index on (reply_to_id) WHERE sender_type = 'bot' guarantees zero duplicates!
    const insertRes = await db.query(
      `INSERT INTO chat_messages (
         id, match_id, user_id, message, moderation_status, sender_type, reply_to_id, answer_source
       ) VALUES ($1, $2, $3, $4, 'approved', 'bot', $5, $6)
       ON CONFLICT DO NOTHING
       RETURNING id, match_id, user_id, message, moderation_status, sender_type, reply_to_id, answer_source, created_at`,
      [botMsgId, matchId, botUser.id, reply.text.slice(0, 500), fanMessageRow.id, reply.source]
    );

    if (insertRes.rows.length === 0) return null;
    const row = insertRes.rows[0];
    const payload = {
      id: row.id,
      matchId: row.match_id,
      userId: row.user_id,
      userName: botUser.name,
      userRole: 'bot',
      senderType: 'bot',
      replyToId: row.reply_to_id,
      answerSource: row.answer_source,
      message: row.message,
      moderationStatus: row.moderation_status,
      createdAt: row.created_at,
    };

    simulatorService.emitEvent({
      type: 'chat',
      matchId,
      message: payload,
    });

    return payload;
  } catch (err) {
    logger.warn('Chat bot reply skipped safely', { message: err.message });
    return null;
  }
}

module.exports = {
  BOT_EMAIL,
  ensureBotUser,
  shouldBotReply,
  buildBotReply,
  maybeReplyToFanMessage,
  resetBotStateForTest,
};
