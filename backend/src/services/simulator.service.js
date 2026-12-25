const crypto = require('crypto');
const db = require('../db');
const env = require('../config/env');
const HttpError = require('../utils/httpError');
const logger = require('../utils/logger');
const { applyDelivery, getSquad } = require('./cricketEngine');
const { serializeMatch } = require('./match.service');

// Listeners notified after a delivery transaction commits (WebSocket server registers here).
const eventListeners = new Set();
// Optional hooks invoked after commit (e.g., Phase 4 async AI commentary).
const postCommitHooks = new Set();
// Optional transactional hook executed inside the ball transaction when an over completes (Phase 3 predictions scoring).
let onOverCompletedTxHook = null;

function subscribeEvents(listener) {
  eventListeners.add(listener);
  return () => eventListeners.delete(listener);
}

function registerPostCommitHook(hook) {
  postCommitHooks.add(hook);
  return () => postCommitHooks.delete(hook);
}

function setOverCompletedTxHook(hook) {
  onOverCompletedTxHook = hook;
}

function emitEvent(event) {
  for (const listener of eventListeners) {
    try {
      listener(event);
    } catch (err) {
      logger.error('Event listener error', { message: err.message });
    }
  }
}

function serializeBall(row) {
  return {
    id: row.id,
    matchId: row.match_id,
    inningsNo: row.innings_no,
    seq: Number(row.seq),
    overNo: Number(row.over_no),
    ballInOver: Number(row.ball_in_over),
    isLegal: Boolean(row.is_legal),
    eventType: row.event_type,
    runsOffBat: Number(row.runs_off_bat),
    extraRuns: Number(row.extra_runs),
    totalRuns: Number(row.total_runs),
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type || null,
    batter: row.batter,
    bowler: row.bowler,
    description: row.description,
    aiCommentary: row.ai_commentary || null,
    aiStatus: row.ai_status || 'pending',
    teamRunsAfter: Number(row.team_runs_after),
    wicketsAfter: Number(row.wickets_after),
    oversAfter: row.overs_after,
    createdAt: row.created_at,
  };
}

async function getBallsSince(matchId, sinceSeq = 0) {
  const safeSince = Number.isFinite(Number(sinceSeq)) ? Math.max(0, Math.floor(Number(sinceSeq))) : 0;

  const matchCheck = await db.query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchCheck.rows.length === 0) {
    throw new HttpError(404, `Match '${matchId}' not found.`);
  }

  const res = await db.query(
    `SELECT * FROM balls
     WHERE match_id = $1 AND seq > $2
     ORDER BY seq ASC`,
    [matchId, safeSince]
  );
  return res.rows.map(serializeBall);
}

/**
 * Generates and persists exactly one ball inside an atomic PostgreSQL transaction.
 * Locks the matches row (FOR UPDATE) so seq is strictly increasing with zero duplicates/races.
 */
async function simulateOneBall(matchId, rawOutcome = null) {
  const commitResult = await db.withTransaction(async (client) => {
    const matchRes = await client.query(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId]
    );
    if (matchRes.rows.length === 0) {
      throw new HttpError(404, `Match '${matchId}' not found.`);
    }
    const match = matchRes.rows[0];

    if (match.status === 'completed') {
      throw new HttpError(409, `Match '${matchId}' is already completed. Reset to continue.`);
    }

    const innRes = await client.query(
      'SELECT * FROM innings WHERE match_id = $1 AND innings_no = $2 FOR UPDATE',
      [matchId, match.current_innings_no]
    );
    if (innRes.rows.length === 0) {
      throw new HttpError(500, `Current innings not found for match '${matchId}'.`);
    }
    const innings = innRes.rows[0];

    if (innings.status === 'completed') {
      throw new HttpError(409, `Innings ${innings.innings_no} is already completed.`);
    }

    const transition = applyDelivery({ match, innings, rawOutcome });
    const seq = Number(match.next_seq);
    const ballId = crypto.randomUUID();

    const insertBallRes = await client.query(
      `INSERT INTO balls (
         id, match_id, innings_no, seq, over_no, ball_in_over, is_legal,
         event_type, runs_off_bat, extra_runs, total_runs, is_wicket, wicket_type,
         batter, bowler, description, ai_status, team_runs_after, wickets_after, overs_after
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10, $11, $12, $13,
         $14, $15, $16, 'pending', $17, $18, $19
       )
       RETURNING *`,
      [
        ballId,
        matchId,
        transition.ball.inningsNo,
        seq,
        transition.ball.overNo,
        transition.ball.ballInOver,
        transition.ball.isLegal,
        transition.ball.eventType,
        transition.ball.runsOffBat,
        transition.ball.extraRuns,
        transition.ball.totalRuns,
        transition.ball.isWicket,
        transition.ball.wicketType,
        transition.ball.batter,
        transition.ball.bowler,
        transition.ball.description,
        transition.ball.teamRunsAfter,
        transition.ball.wicketsAfter,
        transition.ball.oversAfter,
      ]
    );

    const iu = transition.inningsUpdate;
    await client.query(
      `UPDATE innings
       SET runs = $1, wickets = $2, legal_balls = $3, extras = $4,
           wides = $5, no_balls = $6, byes = $7, leg_byes = $8,
           fours = $9, sixes = $10, striker = $11, non_striker = $12,
           bowler = $13, status = $14, updated_at = NOW()
       WHERE id = $15`,
      [
        iu.runs,
        iu.wickets,
        iu.legalBalls,
        iu.extras,
        iu.wides,
        iu.noBalls,
        iu.byes,
        iu.legByes,
        iu.fours,
        iu.sixes,
        iu.striker,
        iu.nonStriker,
        iu.bowler,
        iu.status,
        innings.id,
      ]
    );

    let nextInningsNo = match.current_innings_no;
    let nextMatchStatus = 'live';
    let winner = match.winner;
    let resultSummary = match.result_summary;

    if (transition.inningsCompleted) {
      if (match.current_innings_no === 1) {
        // Transition to innings 2 seamlessly!
        nextInningsNo = 2;
        const target = iu.runs + 1;
        const team2Bat = innings.bowling_team;
        const team2Bowl = innings.batting_team;
        const batSquad = getSquad(team2Bat);
        const bowlSquad = getSquad(team2Bowl);

        await client.query(
          `INSERT INTO innings (
             id, match_id, innings_no, batting_team, bowling_team,
             target, status, striker, non_striker, bowler
           ) VALUES ($1, $2, 2, $3, $4, $5, 'in_progress', $6, $7, $8)
           ON CONFLICT (match_id, innings_no) DO NOTHING`,
          [
            crypto.randomUUID(),
            matchId,
            team2Bat,
            team2Bowl,
            target,
            batSquad.batters[0],
            batSquad.batters[1],
            bowlSquad.bowlers[0],
          ]
        );
      } else {
        // Match completed after innings 2!
        nextMatchStatus = 'completed';
        const inn1Res = await client.query(
          'SELECT batting_team, runs FROM innings WHERE match_id = $1 AND innings_no = 1',
          [matchId]
        );
        const inn1 = inn1Res.rows[0];
        if (iu.runs > inn1.runs) {
          const wicketsLeft = 10 - iu.wickets;
          winner = innings.batting_team;
          resultSummary = `${innings.batting_team} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
        } else if (iu.runs < inn1.runs) {
          const margin = inn1.runs - iu.runs;
          winner = inn1.batting_team;
          resultSummary = `${inn1.batting_team} won by ${margin} run${margin === 1 ? '' : 's'}`;
        } else {
          winner = 'Tie';
          resultSummary = 'Match tied!';
        }
      }
    }

    const updatedMatchRes = await client.query(
      `UPDATE matches
       SET next_seq = $1,
           current_innings_no = $2,
           status = $3,
           winner = $4,
           result_summary = $5,
           updated_at = NOW()
       WHERE id = $6
       RETURNING *`,
      [seq + 1, nextInningsNo, nextMatchStatus, winner, resultSummary, matchId]
    );

    const allInningsRes = await client.query(
      'SELECT * FROM innings WHERE match_id = $1 ORDER BY innings_no ASC',
      [matchId]
    );

    // Phase 3 hook: score predictions atomically when an over completes
    let settledPredictions = [];
    if (transition.overCompleted && onOverCompletedTxHook) {
      settledPredictions = await onOverCompletedTxHook(client, {
        matchId,
        inningsNo: transition.ball.inningsNo,
        overNo: transition.ball.overNo,
      });
    }

    return {
      ball: serializeBall(insertBallRes.rows[0]),
      match: serializeMatch(updatedMatchRes.rows[0], allInningsRes.rows),
      overCompleted: transition.overCompleted,
      inningsCompleted: transition.inningsCompleted,
      settledPredictions,
    };
  });

  // Broadcast ONLY after PostgreSQL commit succeeds!
  const event = {
    type: 'ball',
    seq: commitResult.ball.seq,
    matchId,
    ball: commitResult.ball,
    match: commitResult.match,
    overCompleted: commitResult.overCompleted,
    inningsCompleted: commitResult.inningsCompleted,
  };
  emitEvent(event);

  if (commitResult.settledPredictions && commitResult.settledPredictions.length > 0) {
    emitEvent({
      type: 'predictions_scored',
      matchId,
      inningsNo: commitResult.ball.inningsNo,
      overNo: commitResult.ball.overNo,
      settledCount: commitResult.settledPredictions.length,
    });
  }

  // Trigger async post-commit hooks (Phase 4 Gemini commentary) without blocking ball broadcast
  for (const hook of postCommitHooks) {
    Promise.resolve()
      .then(() => hook(commitResult.ball, commitResult.match))
      .catch((err) => logger.warn('Post-commit hook failed', { message: err.message }));
  }

  return commitResult;
}

/**
 * Resets a match cleanly to innings 1, 0/0 (0.0 ov), seq = 1.
 */
async function resetMatch(matchId) {
  const result = await db.withTransaction(async (client) => {
    const matchRes = await client.query(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId]
    );
    if (matchRes.rows.length === 0) {
      throw new HttpError(404, `Match '${matchId}' not found.`);
    }
    const match = matchRes.rows[0];

    await client.query('DELETE FROM balls WHERE match_id = $1', [matchId]);
    await client.query('DELETE FROM predictions WHERE match_id = $1', [matchId]);
    await client.query('DELETE FROM innings WHERE match_id = $1', [matchId]);

    const batSquad = getSquad(match.team_a);
    const bowlSquad = getSquad(match.team_b);

    await client.query(
      `INSERT INTO innings (
         id, match_id, innings_no, batting_team, bowling_team,
         status, striker, non_striker, bowler
       ) VALUES ($1, $2, 1, $3, $4, 'in_progress', $5, $6, $7)`,
      [
        crypto.randomUUID(),
        matchId,
        match.team_a,
        match.team_b,
        batSquad.batters[0],
        batSquad.batters[1],
        bowlSquad.bowlers[0],
      ]
    );

    const updatedMatchRes = await client.query(
      `UPDATE matches
       SET next_seq = 1,
           current_innings_no = 1,
           status = 'live',
           winner = NULL,
           result_summary = NULL,
           started_at = NOW(),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [matchId]
    );

    const allInningsRes = await client.query(
      'SELECT * FROM innings WHERE match_id = $1 ORDER BY innings_no ASC',
      [matchId]
    );
    return serializeMatch(updatedMatchRes.rows[0], allInningsRes.rows);
  });

  emitEvent({
    type: 'match_reset',
    matchId,
    seq: 0,
    match: result,
  });

  return result;
}

// ---------------------------------------------------------------------------
// Singleton Simulator Loop Manager (prevents duplicate simulator instances!)
// ---------------------------------------------------------------------------
const activeTimers = new Map(); // matchId -> { timer, ticking, completedTicks }

async function tryAcquireDbAdvisoryLock(matchId) {
  if (db.isUsingPglite()) {
    // Embedded PGlite runs in a single Node process; in-process map guard guarantees singleton.
    return true;
  }
  try {
    const res = await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS locked', [
      `krikbuzz_sim_${matchId}`,
    ]);
    return Boolean(res.rows[0]?.locked);
  } catch (err) {
    logger.warn('Advisory lock check failed, falling back to in-process lock', {
      message: err.message,
    });
    return true;
  }
}

async function releaseDbAdvisoryLock(matchId) {
  if (db.isUsingPglite()) return;
  try {
    await db.query('SELECT pg_advisory_unlock(hashtext($1))', [`krikbuzz_sim_${matchId}`]);
  } catch {
    // Best-effort cleanup
  }
}

async function startSimulator(matchId, intervalMs = env.simulatorIntervalMs) {
  const existing = activeTimers.get(matchId);
  if (existing) {
    return { running: true, alreadyRunning: true, matchId, intervalMs: existing.intervalMs };
  }

  const lockAcquired = await tryAcquireDbAdvisoryLock(matchId);
  if (!lockAcquired) {
    logger.info('Another instance holds the simulator advisory lock', { matchId });
    return { running: false, heldByOtherInstance: true, matchId };
  }

  const state = { timer: null, ticking: false, completedTicks: 0, intervalMs };

  const tick = async () => {
    if (state.ticking) return;
    state.ticking = true;
    try {
      const res = await db.query('SELECT status, is_demo FROM matches WHERE id = $1', [matchId]);
      if (res.rows.length === 0) {
        await stopSimulator(matchId);
        return;
      }
      const { status, is_demo: isDemo } = res.rows[0];
      if (status === 'completed') {
        if (isDemo) {
          state.completedTicks += 1;
          // Hold final result briefly (~3 intervals) so viewers see the result, then start a new live match cycle!
          if (state.completedTicks >= 3) {
            state.completedTicks = 0;
            logger.info('Demo match completed; cycling into a fresh live match', { matchId });
            await resetMatch(matchId);
          }
        } else {
          await stopSimulator(matchId);
        }
        return;
      }
      state.completedTicks = 0;
      await simulateOneBall(matchId);
    } catch (err) {
      logger.error('Simulator tick failed', { matchId, message: err.message });
    } finally {
      state.ticking = false;
    }
  };

  state.timer = setInterval(tick, intervalMs);
  if (state.timer.unref) state.timer.unref();
  activeTimers.set(matchId, state);

  await db.query('UPDATE matches SET simulator_running = TRUE, updated_at = NOW() WHERE id = $1', [
    matchId,
  ]);

  logger.info('Started match simulator', { matchId, intervalMs });
  return { running: true, matchId, intervalMs };
}

async function stopSimulator(matchId) {
  const state = activeTimers.get(matchId);
  if (state) {
    clearInterval(state.timer);
    activeTimers.delete(matchId);
    await releaseDbAdvisoryLock(matchId);
  }
  try {
    await db.query(
      'UPDATE matches SET simulator_running = FALSE, updated_at = NOW() WHERE id = $1',
      [matchId]
    );
  } catch {
    // Ignore if DB already closed during shutdown
  }
  logger.info('Stopped match simulator', { matchId });
  return { running: false, matchId };
}

async function stopAllSimulators() {
  const ids = Array.from(activeTimers.keys());
  for (const id of ids) {
    await stopSimulator(id);
  }
}

function isSimulatorRunning(matchId) {
  return activeTimers.has(matchId);
}

module.exports = {
  serializeBall,
  getBallsSince,
  simulateOneBall,
  resetMatch,
  startSimulator,
  stopSimulator,
  stopAllSimulators,
  isSimulatorRunning,
  subscribeEvents,
  registerPostCommitHook,
  setOverCompletedTxHook,
  emitEvent,
};
