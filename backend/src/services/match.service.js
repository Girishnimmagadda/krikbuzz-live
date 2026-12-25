const db = require('../db');
const HttpError = require('../utils/httpError');

function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const balls = legalBalls % 6;
  return `${completed}.${balls}`;
}

function calcRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) return '0.00';
  return (runs / (legalBalls / 6)).toFixed(2);
}

function serializeInnings(row, oversPerInnings) {
  const totalMatchBalls = oversPerInnings * 6;
  const remainingBalls = Math.max(0, totalMatchBalls - row.legal_balls);
  const runsNeeded = row.target ? Math.max(0, row.target - row.runs) : null;
  const requiredRunRate =
    row.target && remainingBalls > 0 && row.status === 'in_progress'
      ? (runsNeeded / (remainingBalls / 6)).toFixed(2)
      : null;

  return {
    id: row.id,
    inningsNo: row.innings_no,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    runs: row.runs,
    wickets: row.wickets,
    legalBalls: row.legal_balls,
    overs: formatOvers(row.legal_balls),
    runRate: calcRunRate(row.runs, row.legal_balls),
    requiredRunRate,
    runsNeeded,
    ballsRemaining: row.target ? remainingBalls : null,
    extras: row.extras,
    wides: row.wides,
    noBalls: row.no_balls,
    byes: row.byes,
    legByes: row.leg_byes,
    fours: row.fours,
    sixes: row.sixes,
    target: row.target,
    status: row.status,
    striker: row.striker,
    nonStriker: row.non_striker,
    bowler: row.bowler,
  };
}

function serializeMatch(matchRow, inningsRows) {
  const innings = inningsRows
    .filter((i) => i.match_id === matchRow.id)
    .sort((a, b) => a.innings_no - b.innings_no)
    .map((i) => serializeInnings(i, matchRow.overs_per_innings));

  const currentInnings =
    innings.find((i) => i.inningsNo === matchRow.current_innings_no) || innings[0] || null;

  return {
    id: matchRow.id,
    title: matchRow.title,
    teamA: matchRow.team_a,
    teamB: matchRow.team_b,
    teamAShort: matchRow.team_a_short,
    teamBShort: matchRow.team_b_short,
    venue: matchRow.venue,
    format: matchRow.format,
    oversPerInnings: matchRow.overs_per_innings,
    status: matchRow.status,
    currentInningsNo: matchRow.current_innings_no,
    latestSeq: Math.max(0, matchRow.next_seq - 1),
    isDemo: matchRow.is_demo,
    simulatorRunning: matchRow.simulator_running,
    winner: matchRow.winner,
    resultSummary: matchRow.result_summary,
    startedAt: matchRow.started_at,
    currentInnings,
    innings,
  };
}

async function listMatches() {
  const matchesRes = await db.query(
    'SELECT * FROM matches ORDER BY is_demo DESC, started_at DESC'
  );
  const inningsRes = await db.query(
    'SELECT * FROM innings ORDER BY match_id, innings_no ASC'
  );
  return matchesRes.rows.map((m) => serializeMatch(m, inningsRes.rows));
}

async function getMatchById(matchId) {
  const matchRes = await db.query('SELECT * FROM matches WHERE id = $1', [matchId]);
  if (matchRes.rows.length === 0) {
    throw new HttpError(404, `Match '${matchId}' not found.`);
  }
  const inningsRes = await db.query(
    'SELECT * FROM innings WHERE match_id = $1 ORDER BY innings_no ASC',
    [matchId]
  );
  return serializeMatch(matchRes.rows[0], inningsRes.rows);
}

module.exports = {
  listMatches,
  getMatchById,
  formatOvers,
  calcRunRate,
  serializeMatch,
  serializeInnings,
};
