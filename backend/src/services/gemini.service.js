const db = require('../db');
const env = require('../config/env');
const logger = require('../utils/logger');

const MAX_CACHE_ENTRIES = 200;
const GENERAL_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const MODERATION_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MATCH_CACHE_TTL_MS = 60 * 1000; // 60 seconds (keyed by matchId + snapshotSeq)

// In-memory TTL cache + in-flight deduplication + priority/cooldown state
const responseCache = new Map(); // cacheKey -> { value, expiresAt }
const inFlightRequests = new Map(); // dedupeKey -> Promise
let activeHighPriorityCalls = 0;
let lastCommentaryAt = 0;
let commentaryCooldownUntil = 0;

function getGeminiConfig() {
  return {
    apiKey: (process.env.GEMINI_API_KEY || env.geminiApiKey || '').trim(),
    model: (process.env.GEMINI_MODEL || env.geminiModel || 'gemini-flash-lite-latest').trim(),
    commentaryMode: (process.env.AI_COMMENTARY_MODE || env.aiCommentaryMode || 'smart')
      .trim()
      .toLowerCase(),
    everyNBalls: Math.max(
      1,
      Number(process.env.AI_COMMENTARY_EVERY_N_BALLS ?? env.aiCommentaryEveryNBalls ?? 6)
    ),
    minIntervalMs: Math.max(
      0,
      Number(process.env.AI_COMMENTARY_MIN_INTERVAL_MS ?? env.aiCommentaryMinIntervalMs ?? 15000)
    ),
    backoffBaseMs: Math.max(
      10,
      Number(process.env.AI_BACKOFF_BASE_MS ?? env.aiBackoffBaseMs ?? 1000)
    ),
    cooldownOn429Ms: Math.max(
      0,
      Number(process.env.AI_COOLDOWN_ON_429_MS ?? env.aiCooldownOn429Ms ?? 30000)
    ),
  };
}

function redactSecrets(text, apiKey) {
  let out = String(text || '');
  if (apiKey) {
    out = out.split(apiKey).join('[REDACTED]');
  }
  return out.replace(/key=[A-Za-z0-9._-]+/gi, 'key=[REDACTED]');
}

function getCached(key) {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(key, value, ttlMs) {
  if (!key || ttlMs <= 0) return;
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) responseCache.delete(oldestKey);
  }
  responseCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function resetGeminiRuntimeStateForTest() {
  responseCache.clear();
  inFlightRequests.clear();
  activeHighPriorityCalls = 0;
  lastCommentaryAt = 0;
  commentaryCooldownUntil = 0;
}

function getGeminiRuntimeStats() {
  return {
    cacheSize: responseCache.size,
    inFlightCount: inFlightRequests.size,
    activeHighPriorityCalls,
    commentaryCooldownActive: Date.now() < commentaryCooldownUntil,
    commentaryCooldownRemainingMs: Math.max(0, commentaryCooldownUntil - Date.now()),
  };
}

/**
 * Decides whether optional background AI commentary should invoke Gemini for this ball.
 * Guarantees we DO NOT call Gemini on every 3-second simulated delivery.
 */
function shouldGenerateCommentary(ball, now = Date.now()) {
  const cfg = getGeminiConfig();

  if (!cfg.apiKey) return { allowed: false, reason: 'missing_api_key' };
  if (cfg.commentaryMode === 'off') return { allowed: false, reason: 'commentary_disabled' };
  if (activeHighPriorityCalls > 0) return { allowed: false, reason: 'yield_to_user_ask' };
  if (now < commentaryCooldownUntil) return { allowed: false, reason: 'cooldown_429' };
  if (cfg.minIntervalMs > 0 && now - lastCommentaryAt < cfg.minIntervalMs) {
    return { allowed: false, reason: 'throttled_interval' };
  }

  if (cfg.commentaryMode === 'every_n') {
    if (Number(ball.seq) % cfg.everyNBalls !== 0) {
      return { allowed: false, reason: 'skipped_frequency' };
    }
    return { allowed: true, reason: 'every_n_hit' };
  }

  // Default 'smart' mode: key cricket moments OR every Nth ball
  const isKeyMoment =
    Boolean(ball.isWicket) ||
    Number(ball.runsOffBat) === 4 ||
    Number(ball.runsOffBat) === 6 ||
    (Boolean(ball.isLegal) && Number(ball.ballInOver) === 6);
  const isPeriodic = Number(ball.seq) % cfg.everyNBalls === 0;

  if (!isKeyMoment && !isPeriodic) {
    return { allowed: false, reason: 'skipped_routine_ball' };
  }
  return { allowed: true, reason: isKeyMoment ? 'key_moment' : 'periodic_ball' };
}

/**
 * Shared server-side Gemini REST helper with:
 * - Exponential backoff on HTTP 429 / 503 (honors Retry-After when present)
 * - Priority tracking (user Ask the Match preempts optional background commentary)
 * - In-flight deduplication (same dedupeKey shares one network call)
 * - Strict secret redaction (API key never logged or returned)
 */
async function callGeminiJsonDetailed(
  prompt,
  {
    temperature = 0.2,
    timeoutMs = 8000,
    retries = 2,
    priority = 'normal', // 'high' | 'normal' | 'low'
    dedupeKey = null,
    cacheKey = null,
    cacheTtlMs = 0,
  } = {}
) {
  if (cacheKey) {
    const cached = getCached(cacheKey);
    if (cached !== null) {
      return { ok: true, data: cached, model: getGeminiConfig().model, fromCache: true };
    }
  }

  const cfg = getGeminiConfig();
  if (!cfg.apiKey) {
    return {
      ok: false,
      model: cfg.model,
      reason: 'missing_api_key',
      error: 'GEMINI_API_KEY is not configured on the backend.',
    };
  }

  if (dedupeKey && inFlightRequests.has(dedupeKey)) {
    return inFlightRequests.get(dedupeKey);
  }

  const execute = async () => {
    if (priority === 'high') activeHighPriorityCalls += 1;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      cfg.model
    )}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;

    let lastFailure = null;
    try {
      for (let attempt = 0; attempt <= retries; attempt++) {
        // Low-priority commentary yields immediately if a user Ask arrived or cooldown started
        if (priority === 'low' && attempt > 0 && activeHighPriorityCalls > 0) {
          return {
            ok: false,
            model: cfg.model,
            reason: 'yield_to_user_ask',
            error: 'Yielded commentary request to prioritize user question.',
          };
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                temperature,
                responseMimeType: 'application/json',
              },
            }),
          });

          if (!res.ok) {
            const status = res.status;
            logger.warn('Gemini API returned non-OK status', { status, attempt, priority });

            if (status === 429 && cfg.cooldownOn429Ms > 0) {
              // Activate cooldown for optional background commentary immediately!
              commentaryCooldownUntil = Math.max(
                commentaryCooldownUntil,
                Date.now() + cfg.cooldownOn429Ms
              );
            }

            lastFailure = {
              ok: false,
              status,
              model: cfg.model,
              reason: `http_${status}`,
              error:
                status === 429
                  ? 'Gemini API rate limit reached (HTTP 429).'
                  : `Gemini API returned HTTP ${status}.`,
            };

            const isRetryable = status === 429 || status === 503 || status === 500;
            // Background low-priority commentary never retries on 429 (saves quota for users!)
            const allowRetry = isRetryable && attempt < retries && !(priority === 'low' && status === 429);

            if (allowRetry) {
              const retryAfterHeader = res.headers?.get?.('retry-after');
              const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
              const backoffMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
                ? Math.min(8000, retryAfterSec * 1000)
                : Math.min(8000, cfg.backoffBaseMs * 2 ** attempt);
              await new Promise((r) => setTimeout(r, backoffMs));
              continue;
            }
            return lastFailure;
          }

          const body = await res.json();
          const rawText = body?.candidates?.[0]?.content?.parts?.[0]?.text || '';
          if (!rawText) {
            return {
              ok: false,
              model: cfg.model,
              reason: 'empty_response',
              error: 'Gemini API returned an empty response.',
            };
          }

          const cleaned = rawText.replace(/```json|```/gi, '').trim();
          const parsed = JSON.parse(cleaned);
          if (cacheKey && cacheTtlMs > 0) {
            setCached(cacheKey, parsed, cacheTtlMs);
          }
          return { ok: true, data: parsed, model: cfg.model, fromCache: false };
        } catch (err) {
          const isTimeout = err.name === 'AbortError';
          const safeMsg = redactSecrets(err.message, cfg.apiKey);
          logger.warn('Gemini API call failed; degrading gracefully', {
            message: safeMsg,
            timeout: isTimeout,
            attempt,
            priority,
          });
          lastFailure = {
            ok: false,
            model: cfg.model,
            reason: isTimeout ? 'timeout' : 'request_failed',
            error: isTimeout ? 'Gemini API request timed out.' : safeMsg,
          };
          if (!isTimeout && attempt < retries) {
            await new Promise((r) => setTimeout(r, Math.min(4000, cfg.backoffBaseMs * 2 ** attempt)));
            continue;
          }
          return lastFailure;
        } finally {
          clearTimeout(timer);
        }
      }
      return lastFailure;
    } finally {
      if (priority === 'high') {
        activeHighPriorityCalls = Math.max(0, activeHighPriorityCalls - 1);
      }
    }
  };

  const promise = execute().finally(() => {
    if (dedupeKey) inFlightRequests.delete(dedupeKey);
  });

  if (dedupeKey) inFlightRequests.set(dedupeKey, promise);
  return promise;
}

async function callGeminiJson(prompt, opts) {
  const result = await callGeminiJsonDetailed(prompt, opts);
  return result.ok ? result.data : null;
}

/**
 * Generates crisp, ball-data-only commentary using Gemini.
 * Never invents players, prior overs, or match statistics outside the supplied ball object.
 */
async function generateBallCommentary(ball) {
  const factPayload = {
    inningsNo: ball.inningsNo,
    over: `${ball.overNo - 1}.${ball.ballInOver}`,
    seq: ball.seq,
    batter: ball.batter,
    bowler: ball.bowler,
    eventType: ball.eventType,
    isLegal: ball.isLegal,
    runsOffBat: ball.runsOffBat,
    extraRuns: ball.extraRuns,
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType || null,
    teamScoreAfter: `${ball.teamRunsAfter}/${ball.wicketsAfter}`,
    oversAfter: ball.oversAfter,
  };

  const prompt = [
    'You are a concise cricket broadcast commentator.',
    'STRICT RULE: Use ONLY the facts in the JSON ball data below.',
    'Do NOT invent players, prior balls, career records, venue weather, partnerships, or any stats not in the JSON.',
    'Write 1 to 2 short energetic commentary sentences.',
    'Return ONLY JSON: {"commentary": "..."}.',
    `Ball data: ${JSON.stringify(factPayload)}`,
  ].join('\n');

  const result = await callGeminiJson(prompt, {
    temperature: 0.4,
    timeoutMs: 6000,
    retries: 0, // Low-priority commentary never retries against rate-limit quota
    priority: 'low',
    dedupeKey: `commentary:${ball.id}`,
  });

  const text = result && typeof result.commentary === 'string' ? result.commentary.trim() : '';
  return text || null;
}

/**
 * Post-commit hook invoked asynchronously AFTER the ball is saved and broadcast over WS.
 * Applies smart throttling / cooldown so commentary never exhausts Gemini free-tier quota
 * and never blocks live scoreboard updates.
 */
async function handlePostCommitCommentary(ball, _match, emitEvent) {
  try {
    const decision = shouldGenerateCommentary(ball);
    if (!decision.allowed) {
      await db.query("UPDATE balls SET ai_status = 'unavailable' WHERE id = $1", [ball.id]);
      return { status: 'skipped', reason: decision.reason, commentary: null };
    }

    lastCommentaryAt = Date.now();
    const commentary = await generateBallCommentary(ball);
    if (!commentary) {
      await db.query("UPDATE balls SET ai_status = 'unavailable' WHERE id = $1", [ball.id]);
      return { status: 'unavailable', commentary: null };
    }

    await db.query(
      "UPDATE balls SET ai_commentary = $1, ai_status = 'generated' WHERE id = $2",
      [commentary, ball.id]
    );

    if (typeof emitEvent === 'function') {
      emitEvent({
        type: 'commentary',
        matchId: ball.matchId,
        ballId: ball.id,
        seq: ball.seq,
        aiCommentary: commentary,
        aiStatus: 'generated',
      });
    }

    return { status: 'generated', commentary };
  } catch (err) {
    logger.warn('Async commentary update failed; scoreboard unaffected', {
      ballId: ball.id,
      message: redactSecrets(err.message, getGeminiConfig().apiKey),
    });
    return { status: 'unavailable', commentary: null };
  }
}

async function moderateTextWithGemini(text) {
  // Fast skip when Gemini is in HTTP 429 cooldown so chat stays instant (local filter still runs!)
  if (Date.now() < commentaryCooldownUntil) {
    return null;
  }

  const normalized = String(text || '').trim().toLowerCase();
  const prompt = [
    'You are a strict sports fan-chat safety moderator.',
    'Classify whether the following cricket fan message contains hate speech, slurs, harassment, profanity, abuse, threats, or self-harm encouragement.',
    'Friendly banter about cricket teams or players (e.g., "What a shot!", "Bad over", "India will win") MUST be allowed.',
    'Respond ONLY with raw JSON: {"blocked": true|false, "reason": "short reason or empty string"}.',
    `Message: ${JSON.stringify(text)}`,
  ].join('\n');

  const key = `moderation:${normalized}`;
  const parsed = await callGeminiJson(prompt, {
    temperature: 0,
    timeoutMs: 5000,
    retries: 1,
    priority: 'normal',
    dedupeKey: key,
    cacheKey: key,
    cacheTtlMs: MODERATION_CACHE_TTL_MS,
  });

  if (parsed && typeof parsed.blocked === 'boolean') {
    return {
      blocked: parsed.blocked,
      reason: parsed.blocked
        ? String(parsed.reason || 'Message flagged as abusive by AI moderation.')
        : null,
      source: 'gemini_ai',
    };
  }
  return null;
}

/**
 * Answers live-match, prediction, or general questions via Gemini with HIGH PRIORITY.
 * Caches reusable general answers (1h) and seq-scoped match answers (60s), and deduplicates
 * concurrent identical questions so fans never trigger duplicate Gemini requests.
 */
async function askGeminiQuestion({
  question,
  questionType,
  verifiedStats,
  conversationContext = [],
  matchId = null,
  snapshotSeq = null,
}) {
  const normalizedQ = String(question || '').trim().toLowerCase();
  const hasContext = conversationContext.length > 0;

  let cacheKey = null;
  let cacheTtlMs = 0;
  let dedupeKey = null;

  if (questionType === 'general' && !hasContext) {
    cacheKey = `ask:general:${normalizedQ}`;
    cacheTtlMs = GENERAL_CACHE_TTL_MS;
    dedupeKey = cacheKey;
  } else if (matchId && snapshotSeq !== null && !hasContext) {
    cacheKey = `ask:${questionType}:${matchId}:seq${snapshotSeq}:${normalizedQ}`;
    cacheTtlMs = MATCH_CACHE_TTL_MS;
    dedupeKey = cacheKey;
  } else {
    dedupeKey = `ask:ctx:${questionType}:${matchId || 'none'}:${normalizedQ}:${conversationContext.length}`;
  }

  const lines = ['You are Krikbuzz Live Match AI Assistant.'];

  if (questionType === 'general') {
    lines.push(
      'Answer the user general knowledge question helpfully, clearly, and concisely.',
      'Do NOT invent live match statistics for the ongoing match.',
      'Return ONLY JSON: {"answer": "...", "refused": false, "isPrediction": false, "citedStats": []}.'
    );
  } else if (questionType === 'prediction') {
    lines.push(
      'The user is asking for a PREDICTION about future events in this cricket match.',
      'Use ONLY the verified PostgreSQL stats JSON for historical context (run rate, sixes so far, etc.).',
      'Explicitly label your response as a prediction/estimate, NOT a guaranteed fact or live statistic.',
      'Set "isPrediction": true.',
      'Return ONLY JSON: {"answer": "...", "refused": false, "isPrediction": true, "citedStats": ["short verified stat"]}.'
    );
  } else {
    lines.push(
      'Answer the user question ONLY using the verified PostgreSQL match statistics JSON and prior conversation context below.',
      'CRITICAL RULES:',
      '1. NEVER invent, guess, or extrapolate live numbers, players, weather, crowd size, toss winner, ticket prices, or career stats not present in the JSON.',
      '2. For evaluative match questions like "Who is the best player?" or "Is India playing well?", DO NOT refuse — answer objectively using the top statistical batter/bowler, run rate, wickets, and boundaries present in the JSON.',
      '3. If the question asks for a specific missing fact absent from the JSON (e.g., toss winner, weather, crowd), set "refused": true and clearly say the match database does not contain that information.',
      '4. Keep answers concise, accurate, and include exact figures from the JSON.',
      'Return ONLY JSON: {"answer": "...", "refused": true|false, "isPrediction": false, "citedStats": ["short stat 1", "short stat 2"]}.'
    );
  }

  if (conversationContext.length > 0) {
    lines.push(`Prior conversation (most recent last): ${JSON.stringify(conversationContext)}`);
  }

  lines.push(`User question: ${JSON.stringify(question)}`);

  if (questionType !== 'general' && verifiedStats) {
    lines.push(`Verified match statistics JSON: ${JSON.stringify(verifiedStats)}`);
  }

  const res = await callGeminiJsonDetailed(lines.join('\n'), {
    temperature: questionType === 'general' ? 0.5 : 0.2,
    timeoutMs: 8000,
    retries: 2,
    priority: 'high', // Always preempts background commentary
    dedupeKey,
    cacheKey,
    cacheTtlMs,
  });

  if (!res.ok) {
    return { ok: false, error: res.error, reason: res.reason, model: res.model };
  }

  const parsed = res.data;
  if (parsed && typeof parsed.answer === 'string') {
    return {
      ok: true,
      model: res.model,
      fromCache: Boolean(res.fromCache),
      answer: parsed.answer.trim(),
      refused: Boolean(parsed.refused),
      isPrediction: Boolean(parsed.isPrediction || questionType === 'prediction'),
      citedStats: Array.isArray(parsed.citedStats) ? parsed.citedStats.map(String).slice(0, 6) : [],
      source:
        questionType === 'general'
          ? 'gemini_general'
          : questionType === 'prediction'
          ? 'gemini_prediction'
          : 'gemini_grounded',
    };
  }

  return {
    ok: false,
    model: res.model,
    reason: 'invalid_json_shape',
    error: 'Gemini API returned an unexpected JSON shape.',
  };
}

module.exports = {
  getGeminiConfig,
  getGeminiRuntimeStats,
  resetGeminiRuntimeStateForTest,
  shouldGenerateCommentary,
  callGeminiJsonDetailed,
  callGeminiJson,
  generateBallCommentary,
  handlePostCommitCommentary,
  moderateTextWithGemini,
  askGeminiQuestion,
};
