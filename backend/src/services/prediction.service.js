const crypto = require('crypto');
const db = require('../db');
const HttpError = require('../utils/httpError');
const logger = require('../utils/logger');

const BUCKETS = [
  { index: 0, label: '0-5', min: 0, max: 5 },
  { index: 1, label: '6-10', min: 6, max: 10 },
  { index: 2, label: '11+', min: 11, max: Infinity },
];

function getBucketFromLabel(label) {
  const normalized = String(label || '').trim();
  const found = BUCKETS.find((b) => b.label === normalized);
  if (!found) {
    throw new HttpError(400, "Invalid prediction bucket. Allowed values: '0-5', '6-10', '11+'.");
  }
  return found;
}

function getBucketForRuns(runs) {
  const safeRuns = Math.max(0, Number(runs) || 0);
  if (safeRuns <= 5) return BUCKETS[0];
  if (safeRuns <= 10) return BUCKETS[1];
  return BUCKETS[2];
}

function calculatePoints(predictedIndex, actualIndex) {
  const diff = Math.abs(Number(predictedIndex) - Number(actualIndex));
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

function serializePrediction(row) {
  return {
    id: row.id,
    userId: row.user_id,
    matchId: row.match_id,
    inningsNo: Number(row.innings_no),
    overNo: Number(row.over_no),
    bucket: row.bucket_label,
    bucketLabel: row.bucket_label,
    bucketIndex: Number(row.bucket_index),
    actualRuns: row.actual_runs !== null ? Number(row.actual_runs) : null,
    actualBucket:
      row.actual_bucket !== null ? BUCKETS[Number(row.actual_bucket)]?.label || null : null,
    pointsAwarded: row.points_awarded !== null ? Number(row.points_awarded) : null,
    status: row.status,
    createdAt: row.created_at,
    scoredAt: row.scored_at || null,
  };
}

/**
 * Submits a prediction atomically inside a PostgreSQL transaction.
 * Locks the match row to prevent races with the simulator starting the target over.
 */
async function submitPrediction({ userId, matchId, inningsNo, overNo, bucketLabel }) {
  const bucket = getBucketFromLabel(bucketLabel);

  return db.withTransaction(async (client) => {
    const matchRes = await client.query('SELECT * FROM matches WHERE id = $1 FOR UPDATE', [
      matchId,
    ]);
    if (matchRes.rows.length === 0) {
      throw new HttpError(404, `Match '${matchId}' not found.`);
    }
    const match = matchRes.rows[0];

    if (match.status === 'completed') {
      throw new HttpError(409, 'Predictions are closed because the match is completed.');
    }

    if (overNo < 1 || overNo > match.overs_per_innings) {
      throw new HttpError(
        400,
        `Invalid overNo. Must be between 1 and ${match.overs_per_innings}.`
      );
    }

    if (inningsNo < match.current_innings_no) {
      throw new HttpError(409, `Innings ${inningsNo} is already completed and locked.`);
    }

    if (inningsNo === match.current_innings_no) {
      const innRes = await client.query(
        'SELECT legal_balls, status FROM innings WHERE match_id = $1 AND innings_no = $2',
        [matchId, inningsNo]
      );
      const inn = innRes.rows[0];
      if (!inn || inn.status === 'completed') {
        throw new HttpError(409, `Innings ${inningsNo} is locked.`);
      }

      const currentOver = Math.floor(Number(inn.legal_balls) / 6) + 1;
      if (overNo < currentOver) {
        throw new HttpError(
          409,
          `Over ${overNo} of innings ${inningsNo} has already completed and is locked.`
        );
      }

      // Check if ANY delivery (including wide/no-ball) has already been bowled in this over
      const startedCheck = await client.query(
        'SELECT COUNT(*)::int AS cnt FROM balls WHERE match_id = $1 AND innings_no = $2 AND over_no = $3',
        [matchId, inningsNo, overNo]
      );
      if (startedCheck.rows[0].cnt > 0) {
        throw new HttpError(
          409,
          `Predictions for innings ${inningsNo}, over ${overNo} are locked because the over has started.`
        );
      }
    }

    // Explicit duplicate check (backed by UNIQUE (user_id, match_id, innings_no, over_no))
    const dupCheck = await client.query(
      `SELECT id FROM predictions
       WHERE user_id = $1 AND match_id = $2 AND innings_no = $3 AND over_no = $4`,
      [userId, matchId, inningsNo, overNo]
    );
    if (dupCheck.rows.length > 0) {
      throw new HttpError(
        409,
        `You already submitted a prediction for innings ${inningsNo}, over ${overNo}.`
      );
    }

    const insertRes = await client.query(
      `INSERT INTO predictions (
         id, user_id, match_id, innings_no, over_no, bucket_label, bucket_index, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
       RETURNING *`,
      [crypto.randomUUID(), userId, matchId, inningsNo, overNo, bucket.label, bucket.index]
    );

    return serializePrediction(insertRes.rows[0]);
  });
}

/**
 * Executed INSIDE the simulator's over-completion transaction.
 * Computes exact total runs conceded in (matchId, inningsNo, overNo) including extras,
 * then scores all pending predictions (10 exact / 3 adjacent / 0 otherwise).
 */
async function scoreCompletedOver(client, { matchId, inningsNo, overNo }) {
  const runsRes = await client.query(
    `SELECT COALESCE(SUM(total_runs), 0)::int AS total_runs
     FROM balls
     WHERE match_id = $1 AND innings_no = $2 AND over_no = $3`,
    [matchId, inningsNo, overNo]
  );
  const actualRuns = Number(runsRes.rows[0]?.total_runs || 0);
  const actualBucket = getBucketForRuns(actualRuns);

  const pendingRes = await client.query(
    `SELECT id, user_id, bucket_index
     FROM predictions
     WHERE match_id = $1 AND innings_no = $2 AND over_no = $3 AND status = 'pending'
     FOR UPDATE`,
    [matchId, inningsNo, overNo]
  );

  const settled = [];
  for (const pred of pendingRes.rows) {
    const points = calculatePoints(pred.bucket_index, actualBucket.index);
    await client.query(
      `UPDATE predictions
       SET actual_runs = $1,
           actual_bucket = $2,
           points_awarded = $3,
           status = 'scored',
           scored_at = NOW()
       WHERE id = $4`,
      [actualRuns, actualBucket.index, points, pred.id]
    );
    settled.push({
      id: pred.id,
      userId: pred.user_id,
      actualRuns,
      actualBucket: actualBucket.label,
      pointsAwarded: points,
    });
  }

  if (settled.length > 0) {
    logger.info('Scored over predictions', {
      matchId,
      inningsNo,
      overNo,
      actualRuns,
      bucket: actualBucket.label,
      count: settled.length,
    });
  }

  return settled;
}

async function getUserPredictions(matchId, userId) {
  const matchCheck = await db.query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchCheck.rows.length === 0) {
    throw new HttpError(404, `Match '${matchId}' not found.`);
  }

  const res = await db.query(
    `SELECT * FROM predictions
     WHERE match_id = $1 AND user_id = $2
     ORDER BY innings_no DESC, over_no DESC, created_at DESC`,
    [matchId, userId]
  );
  return res.rows.map(serializePrediction);
}

async function getLeaderboard(matchId) {
  const matchCheck = await db.query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchCheck.rows.length === 0) {
    throw new HttpError(404, `Match '${matchId}' not found.`);
  }

  const res = await db.query(
    `SELECT
       u.id AS user_id,
       u.name AS name,
       COALESCE(SUM(CASE WHEN p.status = 'scored' THEN p.points_awarded ELSE 0 END), 0)::int AS total_points,
       COUNT(CASE WHEN p.status = 'scored' AND p.points_awarded = 10 THEN 1 END)::int AS exact_hits,
       COUNT(CASE WHEN p.status = 'scored' AND p.points_awarded = 3 THEN 1 END)::int AS adjacent_hits,
       COUNT(CASE WHEN p.status = 'scored' THEN 1 END)::int AS scored_count,
       COUNT(CASE WHEN p.status = 'pending' THEN 1 END)::int AS pending_count,
       COUNT(p.id)::int AS total_predictions
     FROM predictions p
     INNER JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1
     GROUP BY u.id, u.name
     ORDER BY total_points DESC, exact_hits DESC, adjacent_hits DESC, u.name ASC`,
    [matchId]
  );

  return res.rows.map((row, idx) => ({
    rank: idx + 1,
    userId: row.user_id,
    name: row.name,
    totalPoints: Number(row.total_points),
    exactHits: Number(row.exact_hits),
    adjacentHits: Number(row.adjacent_hits),
    scoredCount: Number(row.scored_count),
    pendingCount: Number(row.pending_count),
    totalPredictions: Number(row.total_predictions),
  }));
}

module.exports = {
  BUCKETS,
  getBucketFromLabel,
  getBucketForRuns,
  calculatePoints,
  submitPrediction,
  scoreCompletedOver,
  getUserPredictions,
  getLeaderboard,
};
