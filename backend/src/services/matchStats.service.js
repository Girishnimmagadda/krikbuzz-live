const crypto = require('crypto');
const db = require('../db');
const HttpError = require('../utils/httpError');
const matchService = require('./match.service');
const geminiService = require('./gemini.service');
const cricketKnowledge = require('./cricketKnowledge.service');

// Strictly private/non-existent match facts NOT in DB (always refused honestly, never invented)
const UNSUPPORTED_FACT_PATTERNS = [
  /\b(weather|temperature|rain\s+forecast|humidity|wind\s+speed|pitch\s+report)\b/i,
  /\b(ticket\s+price|ticket\s+cost|crowd\s+size|attendance|seat\s+number)\b/i,
  /\b(who\s+won\s+the\s+toss|coin\s+flip|toss\s+result)\b/i,
  /\b(salary|net\s+worth|wife|girlfriend|married|phone\s+number|home\s+address)\b/i,
];

// Future-outcome prediction questions (answered with explicit Prediction label!)
const PREDICTION_PATTERNS = [
  /\b(might|could|will|likely|chance|odds|predict|prediction|forecast|expect|estimate)\b.*\b(next\s+over|six|sixes|four|fours|wicket|wickets|score|win|lose|winner|runs|target|match)\b/i,
  /\b(who\s+will\s+win|predict\s+the\s+winner|next\s+over\s+prediction|how\s+many\s+sixes\s+might)\b/i,
];

// Live match keywords (grounded strictly on verified PostgreSQL match stats)
const LIVE_MATCH_PATTERNS = [
  /\b(score|runs?|wickets?|overs?|run\s*rate|crr|rrr|required|target|chase|extras?|wides?|no[- ]balls?|byes?|leg[- ]byes?)\b/i,
  /\b(four|fours|six|sixes|boundar|batter|batsman|bowler|striker|crease|player|scorer|top\s+scorer|best\s+player)\b/i,
  /\b(last\s+five|last\s+5|recent\s+balls?|last\s+ball|last\s+over|previous\s+over|highest\s+over|biggest\s+over)\b/i,
  /\b(india|australia|ind|aus|playing\s+well|doing\s+well|performing|match\s+status|winner|won|result|venue|stadium)\b/i,
  /\b(balls?\s+(has\s+)?(he|she|they)\s+faced|how\s+many\s+balls|his\s+strike|his\s+runs|his\s+stats|follow[- ]?up)\b/i,
];

// Pure general cricket knowledge patterns checked before LIVE_MATCH_PATTERNS
// so "Who is the captain of India?", "What is a six?", "What is LBW?", etc. never fall into score fallback!
const GENERAL_CRICKET_PATTERNS = [
  /\b(captain of (?:the )?india(?:n)?(?: cricket)?(?: team)?|india(?:n)? (?:cricket )?(?:team )?captain|team india(?:'s|s)? captain|who captains india)\b/i,
  /\b(what is cricket|explain cricket|cricket basics|rules of cricket|cricket rules)\b/i,
  /\b(difference between test and odi|test vs odi|odi vs test|cricket formats)\b/i,
  /\b(what is (a |an )?(six|four|wide|no[- ]ball|lbw|over|bye|leg[- ]bye|duck|century|powerplay|drs|dls|super over|hat[- ]trick|yorker|bouncer|googly|free hit))\b/i,
  /\b(best batsman|greatest batsman|favourite player|favorite player|best cricketer|tournaments|world record)\b/i,
];

function classifyQuestion(question, hasFollowUpContext = false) {
  const q = cricketKnowledge.normalizeText(question);
  if (UNSUPPORTED_FACT_PATTERNS.some((rx) => rx.test(q))) return 'unsupported';
  if (PREDICTION_PATTERNS.some((rx) => rx.test(q))) return 'prediction';
  if (GENERAL_CRICKET_PATTERNS.some((rx) => rx.test(q))) return 'general';
  if (LIVE_MATCH_PATTERNS.some((rx) => rx.test(q))) return 'live_match';
  if (hasFollowUpContext && /\b(he|him|his|she|her|they|them|their|that|it)\b/i.test(q)) {
    return 'live_match';
  }
  return 'general';
}

function isClearlyUnsupported(question) {
  return classifyQuestion(question) === 'unsupported';
}

function buildRefusalMessage(match) {
  return `I cannot verify that from the Krikbuzz Live database for "${match.title}". I only report verified live match statistics stored in PostgreSQL (scores, wickets, overs, run rate, extras, boundaries, batters, bowlers, ball history, and over summaries) — I will not invent missing facts like weather, toss, ticket prices, or personal info.`;
}

/**
 * Retrieves verified match statistics directly from PostgreSQL.
 */
async function getVerifiedMatchStats(matchId) {
  const match = await matchService.getMatchById(matchId);

  const oversRes = await db.query(
    `SELECT innings_no, over_no,
            COALESCE(SUM(total_runs), 0)::int AS runs,
            COUNT(CASE WHEN is_wicket THEN 1 END)::int AS wickets,
            COALESCE(SUM(extra_runs), 0)::int AS extras,
            COUNT(CASE WHEN runs_off_bat = 4 THEN 1 END)::int AS fours,
            COUNT(CASE WHEN runs_off_bat = 6 THEN 1 END)::int AS sixes
     FROM balls
     WHERE match_id = $1
     GROUP BY innings_no, over_no
     ORDER BY innings_no ASC, over_no ASC`,
    [matchId]
  );

  const allBallsRes = await db.query(
    `SELECT seq, innings_no, over_no, ball_in_over, event_type, is_legal,
            runs_off_bat, extra_runs, total_runs, is_wicket, batter, bowler,
            description, team_runs_after, wickets_after, overs_after
     FROM balls
     WHERE match_id = $1
     ORDER BY seq DESC
     LIMIT 12`,
    [matchId]
  );

  const battersRes = await db.query(
    `SELECT innings_no, batter,
            COALESCE(SUM(runs_off_bat), 0)::int AS runs,
            COUNT(CASE WHEN event_type != 'wide' THEN 1 END)::int AS balls_faced,
            COUNT(CASE WHEN runs_off_bat = 4 THEN 1 END)::int AS fours,
            COUNT(CASE WHEN runs_off_bat = 6 THEN 1 END)::int AS sixes,
            BOOL_OR(is_wicket) AS out
     FROM balls
     WHERE match_id = $1
     GROUP BY innings_no, batter
     ORDER BY runs DESC, balls_faced ASC`,
    [matchId]
  );

  const bowlersRes = await db.query(
    `SELECT innings_no, bowler,
            COUNT(CASE WHEN is_legal THEN 1 END)::int AS legal_balls,
            COALESCE(SUM(CASE WHEN event_type IN ('bye', 'leg_bye') THEN 0 ELSE total_runs END), 0)::int AS runs_conceded,
            COUNT(CASE WHEN is_wicket THEN 1 END)::int AS wickets,
            COUNT(CASE WHEN event_type = 'wide' THEN 1 END)::int AS wides,
            COUNT(CASE WHEN event_type = 'no_ball' THEN 1 END)::int AS no_balls
     FROM balls
     WHERE match_id = $1
     GROUP BY innings_no, bowler
     ORDER BY wickets DESC, runs_conceded ASC`,
    [matchId]
  );

  const predRes = await db.query(
    `SELECT COUNT(*)::int AS total_predictions,
            COUNT(CASE WHEN status = 'scored' THEN 1 END)::int AS scored_predictions
     FROM predictions
     WHERE match_id = $1`,
    [matchId]
  );

  const recentBalls = allBallsRes.rows.reverse().map((b) => ({
    seq: Number(b.seq),
    inningsNo: Number(b.innings_no),
    overNo: Number(b.over_no),
    ballInOver: Number(b.ball_in_over),
    over: `${b.over_no - 1}.${b.ball_in_over}`,
    eventType: b.event_type,
    isLegal: Boolean(b.is_legal),
    runsOffBat: Number(b.runs_off_bat),
    extraRuns: Number(b.extra_runs),
    totalRuns: Number(b.total_runs),
    isWicket: Boolean(b.is_wicket),
    batter: b.batter,
    bowler: b.bowler,
    teamScoreAfter: `${b.team_runs_after}/${b.wickets_after}`,
    oversAfter: b.overs_after,
    description: b.description,
  }));

  return {
    match: {
      id: match.id,
      title: match.title,
      teamA: match.teamA,
      teamB: match.teamB,
      venue: match.venue,
      format: match.format,
      oversPerInnings: match.oversPerInnings,
      status: match.status,
      currentInningsNo: match.currentInningsNo,
      latestSeq: match.latestSeq,
      winner: match.winner,
      resultSummary: match.resultSummary,
    },
    innings: match.innings.map((i) => ({
      inningsNo: i.inningsNo,
      battingTeam: i.battingTeam,
      bowlingTeam: i.bowlingTeam,
      runs: i.runs,
      wickets: i.wickets,
      legalBalls: i.legalBalls,
      overs: i.overs,
      runRate: i.runRate,
      target: i.target,
      runsNeeded: i.runsNeeded,
      ballsRemaining: i.ballsRemaining,
      requiredRunRate: i.requiredRunRate,
      extras: i.extras,
      wides: i.wides,
      noBalls: i.noBalls,
      byes: i.byes,
      legByes: i.legByes,
      fours: i.fours,
      sixes: i.sixes,
      striker: i.striker,
      nonStriker: i.nonStriker,
      bowler: i.bowler,
      status: i.status,
    })),
    oversBreakdown: oversRes.rows.map((r) => ({
      inningsNo: Number(r.innings_no),
      overNo: Number(r.over_no),
      runs: Number(r.runs),
      wickets: Number(r.wickets),
      extras: Number(r.extras),
      fours: Number(r.fours),
      sixes: Number(r.sixes),
    })),
    batters: battersRes.rows.map((r) => ({
      inningsNo: Number(r.innings_no),
      batter: r.batter,
      runs: Number(r.runs),
      ballsFaced: Number(r.balls_faced),
      fours: Number(r.fours),
      sixes: Number(r.sixes),
      out: Boolean(r.out),
    })),
    bowlers: bowlersRes.rows.map((r) => ({
      inningsNo: Number(r.innings_no),
      bowler: r.bowler,
      overs: matchService.formatOvers(Number(r.legal_balls)),
      runsConceded: Number(r.runs_conceded),
      wickets: Number(r.wickets),
      wides: Number(r.wides),
      noBalls: Number(r.no_balls),
    })),
    recentBalls,
    predictionsSummary: predRes.rows[0] || { total_predictions: 0, scored_predictions: 0 },
  };
}

/**
 * Finds a player name mentioned in prior conversation turns (for follow-ups like "How many balls has he faced?").
 */
function resolvePlayerFromContext(conversationContext, stats) {
  const knownPlayers = new Set([
    ...stats.batters.map((b) => b.batter),
    ...stats.bowlers.map((b) => b.bowler),
  ]);

  for (let i = conversationContext.length - 1; i >= 0; i--) {
    const turnText = `${conversationContext[i].answer || ''} ${conversationContext[i].question || ''}`;
    for (const name of knownPlayers) {
      if (turnText.toLowerCase().includes(name.toLowerCase())) {
        return name;
      }
    }
  }
  return null;
}

/**
 * Deterministic PostgreSQL-grounded fallback answer generator when Gemini is unavailable.
 * Never invents live statistics, and explicitly labels predictions & unavailable general Q&A.
 */
function answerFallback(question, questionType, stats, conversationContext = [], aiFailure = null) {
  const q = question.toLowerCase();
  const currentInn =
    stats.innings.find((i) => i.inningsNo === stats.match.currentInningsNo) || stats.innings[0];

  if (questionType === 'general') {
    // First check greeting or verified general cricket FAQ fallback (NEVER pretends Gemini answered!)
    if (cricketKnowledge.isGreeting(question)) {
      return {
        answer: cricketKnowledge.pickGreetingReply(),
        status: 'fallback',
        refused: false,
        isPrediction: false,
        citedStats: [],
        source: 'cricket_faq_fallback',
        errorMessage: aiFailure?.error || null,
      };
    }

    const faq = cricketKnowledge.lookupCricketFaq(question);
    if (faq.matched) {
      return {
        answer: faq.answer,
        status: 'fallback',
        refused: false,
        isPrediction: false,
        citedStats: [faq.topic],
        source: 'cricket_faq_fallback',
        errorMessage: aiFailure?.error || null,
      };
    }

    const isMissingKey = aiFailure?.reason === 'missing_api_key';
    const isQuota429 = aiFailure?.status === 429 || aiFailure?.reason === 'http_429';
    return {
      answer: isMissingKey
        ? 'Google Gemini AI is not currently configured on the backend, so I cannot answer this open-ended question right now. Your question has been saved to your history.'
        : isQuota429
        ? 'Google Gemini API is temporarily unavailable due to a provider rate/quota limit (HTTP 429). Your question has been saved — try again once quota resets, or ask about the live match score, rules, LBW, formats, or players.'
        : `Google Gemini API is temporarily unavailable (${aiFailure?.error || 'request failed'}). Your question has been saved to your history — please try again shortly.`,
      status: 'unavailable',
      refused: false,
      isPrediction: false,
      citedStats: [],
      source: 'gemini_unavailable',
      errorMessage: aiFailure?.error || 'GEMINI_API_KEY not configured or Gemini unavailable.',
    };
  }

  if (questionType === 'prediction') {
    const oversPlayed = currentInn && currentInn.legalBalls > 0 ? currentInn.legalBalls / 6 : 0;
    const totalSixes = stats.innings.reduce((s, i) => s + i.sixes, 0);
    const totalOvers = stats.innings.reduce((s, i) => s + i.legalBalls, 0) / 6;
    const avgSixesPerOver = totalOvers > 0 ? (totalSixes / totalOvers).toFixed(2) : '0.00';

    if (/(six|sixes)/.test(q)) {
      const est = Math.max(0, Math.round(Number(avgSixesPerOver)));
      return {
        answer: `Prediction (not a guaranteed live statistic): Based on the verified rate of ${totalSixes} six${
          totalSixes === 1 ? '' : 'es'
        } across ${totalOvers.toFixed(1)} overs (${avgSixesPerOver} sixes/over), roughly ${est}–${
          est + 1
        } sixes might be hit in the next over.`,
        status: 'fallback',
        refused: false,
        isPrediction: true,
        citedStats: [
          `Total sixes so far: ${totalSixes}`,
          `Sixes per over: ${avgSixesPerOver}`,
          `Overs bowled: ${oversPlayed.toFixed(1)} (current inn)`,
        ],
        source: 'db_grounded_prediction_fallback',
      };
    }

    return {
      answer: `Prediction (not a guaranteed live statistic): Based on current verified scoring (${currentInn?.battingTeam} ${currentInn?.runs}/${currentInn?.wickets} at CRR ${currentInn?.runRate}), outcomes remain uncertain and depend on upcoming deliveries. Use the Predictions page (0-5, 6-10, 11+) to lock in your call!`,
      status: 'fallback',
      refused: false,
      isPrediction: true,
      citedStats: [
        `Score: ${currentInn?.runs}/${currentInn?.wickets}`,
        `CRR: ${currentInn?.runRate}`,
      ],
      source: 'db_grounded_prediction_fallback',
    };
  }

  if (!currentInn) {
    return {
      answer: buildRefusalMessage(stats.match),
      status: 'refused',
      refused: true,
      isPrediction: false,
      citedStats: [],
      source: 'grounded_refusal',
    };
  }

  // Follow-up: "How many balls has he faced?"
  if (/(balls?\s+(has\s+)?(he|she|they)\s+faced|how\s+many\s+balls|his\s+stats|his\s+runs)/.test(q)) {
    const playerName = resolvePlayerFromContext(conversationContext, stats) || stats.batters[0]?.batter;
    const batter = stats.batters.find((b) => b.batter === playerName);
    if (!batter) {
      return {
        answer: 'No batting deliveries have been recorded yet in this match.',
        status: 'refused',
        refused: true,
        isPrediction: false,
        citedStats: [],
        source: 'grounded_refusal',
      };
    }
    const sr = batter.ballsFaced > 0 ? ((batter.runs / batter.ballsFaced) * 100).toFixed(1) : '0.0';
    return {
      answer: `${batter.batter} (Innings ${batter.inningsNo}) has faced ${batter.ballsFaced} ball${
        batter.ballsFaced === 1 ? '' : 's'
      }, scoring ${batter.runs} runs (${batter.fours} fours, ${batter.sixes} sixes, strike rate ${sr}).`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: [
        `${batter.batter}: ${batter.runs} (${batter.ballsFaced} balls)`,
        `SR: ${sr}`,
      ],
      source: 'db_grounded_fallback',
    };
  }

  // Last 5 balls
  if (/(last\s+five|last\s+5|recent\s+balls?)/.test(q)) {
    const last5 = stats.recentBalls.slice(-5);
    if (last5.length === 0) {
      return {
        answer: 'No deliveries have been bowled yet in this match.',
        status: 'refused',
        refused: true,
        isPrediction: false,
        citedStats: [],
        source: 'grounded_refusal',
      };
    }
    const lines = last5.map(
      (b) => `#${b.seq} (${b.over}): ${b.description} [${b.teamScoreAfter}]`
    );
    return {
      answer: `Last ${last5.length} verified deliveries: ${lines.join(' | ')}`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: last5.map((b) => `#${b.seq}: ${b.totalRuns} run${b.totalRuns === 1 ? '' : 's'}${b.isWicket ? ' (W)' : ''}`),
      source: 'db_grounded_fallback',
    };
  }

  // Last over summary
  if (/(last\s+over|previous\s+over)/.test(q)) {
    if (stats.oversBreakdown.length === 0) {
      return {
        answer: 'No over has started yet in this match.',
        status: 'refused',
        refused: true,
        isPrediction: false,
        citedStats: [],
        source: 'grounded_refusal',
      };
    }
    const lastOver = stats.oversBreakdown[stats.oversBreakdown.length - 1];
    return {
      answer: `Latest recorded over (Innings ${lastOver.inningsNo}, Over ${lastOver.overNo}): ${lastOver.runs} runs, ${lastOver.wickets} wicket${
        lastOver.wickets === 1 ? '' : 's'
      }, ${lastOver.extras} extras (${lastOver.fours} fours, ${lastOver.sixes} sixes).`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: [
        `Inn ${lastOver.inningsNo} Ov ${lastOver.overNo}: ${lastOver.runs} runs`,
        `Wickets: ${lastOver.wickets}`,
        `Extras: ${lastOver.extras}`,
      ],
      source: 'db_grounded_fallback',
    };
  }

  // Best bowler — explain subjectivity, mention bowling legends, and separate live demo match stats
  if (/(best\s+bowler|greatest\s+bowler|top\s+bowler)/.test(q)) {
    const generalPart =
      'Who is the "best bowler" in cricket is subjective — it depends on format, conditions, and pace vs spin. In general cricket, widely admired legends include Muttiah Muralitharan, Shane Warne, Wasim Akram, Glenn McGrath, Dale Steyn, and modern stars like Jasprit Bumrah and Pat Cummins.';
    const topBowl = stats.bowlers[0];
    const cited = ['General Cricket (subjective)'];
    let liveSection = 'Live demo match stats: No deliveries have been bowled yet in this match.';
    if (topBowl && (topBowl.wickets > 0 || topBowl.overs !== '0.0')) {
      liveSection = `Live demo match stats (separate from general opinion): Leading bowler is ${topBowl.bowler} (${topBowl.wickets}/${topBowl.runsConceded} in ${topBowl.overs} overs).`;
      cited.push(`Live — ${topBowl.bowler}: ${topBowl.wickets}/${topBowl.runsConceded}`);
    }
    return {
      answer: `${generalPart}\n\n${liveSection}`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: cited,
      source: 'db_grounded_fallback',
    };
  }

  // Current run rate
  if (/(current\s+run\s*rate|\bcrr\b|run\s*rate)/.test(q) && !/(required|\brrr\b|target)/.test(q)) {
    return {
      answer: `Current run rate (CRR) for ${currentInn.battingTeam} is ${currentInn.runRate} runs per over (${currentInn.runs}/${currentInn.wickets} in ${currentInn.overs} overs).`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: [
        `CRR: ${currentInn.runRate}`,
        `${currentInn.battingTeam}: ${currentInn.runs}/${currentInn.wickets} (${currentInn.overs})`,
      ],
      source: 'db_grounded_fallback',
    };
  }

  // Best player — explain subjectivity, give general cricket context, and clearly separate live demo match stats
  if (/(best\s+player|player\s+of\s+the\s+match|mvp|star\s+player)/.test(q)) {
    const generalPart =
      'Who is the "best player" in cricket is subjective — it depends on format (Test, ODI, T20) and role. In general cricket, widely admired legends include Don Bradman (Tests), Sachin Tendulkar and Virat Kohli (all-format batting), MS Dhoni (captaincy & finishing), Jacques Kallis (all-rounder), and Jasprit Bumrah / Shane Warne / Muttiah Muralitharan (bowling).';

    const topBat = stats.batters[0];
    const topBowl = stats.bowlers[0];
    const liveParts = [];
    const cited = ['General Cricket (subjective)'];

    if (topBat) {
      liveParts.push(
        `Top batter: ${topBat.batter} (${topBat.runs} runs off ${topBat.ballsFaced} balls, ${topBat.fours}x4, ${topBat.sixes}x6).`
      );
      cited.push(`Live — ${topBat.batter}: ${topBat.runs} (${topBat.ballsFaced})`);
    }
    if (topBowl && (topBowl.wickets > 0 || topBowl.overs !== '0.0')) {
      liveParts.push(
        `Leading bowler: ${topBowl.bowler} (${topBowl.wickets}/${topBowl.runsConceded} in ${topBowl.overs} overs).`
      );
      cited.push(`Live — ${topBowl.bowler}: ${topBowl.wickets}/${topBowl.runsConceded}`);
    }

    const liveSection =
      liveParts.length > 0
        ? `Live demo match stats (separate from general opinion): ${liveParts.join(' ')}`
        : 'Live demo match stats: No deliveries have been bowled yet in this match.';

    return {
      answer: `${generalPart}\n\n${liveSection}`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: cited,
      source: 'db_grounded_fallback',
    };
  }

  // Team assessment ("Is India playing well?")
  if (/(playing\s+well|doing\s+well|performing|how\s+is\s+(india|australia))/.test(q)) {
    const wantsTeam = q.includes('australia') ? 'Australia' : 'India';
    const teamInn = stats.innings.find((i) => i.battingTeam.toLowerCase() === wantsTeam.toLowerCase());
    if (!teamInn) {
      return {
        answer: `${wantsTeam} has not batted yet in this match. Current batting team is ${currentInn.battingTeam} (${currentInn.runs}/${currentInn.wickets} in ${currentInn.overs} ov).`,
        status: 'fallback',
        refused: false,
        isPrediction: false,
        citedStats: [`Current: ${currentInn.battingTeam} ${currentInn.runs}/${currentInn.wickets}`],
        source: 'db_grounded_fallback',
      };
    }
    const crrNum = Number(teamInn.runRate || 0);
    const assessment =
      teamInn.legalBalls === 0
        ? 'just getting started'
        : crrNum >= 10 && teamInn.wickets <= 3
        ? 'playing very strongly'
        : crrNum >= 7 && teamInn.wickets <= 5
        ? 'in a solid position'
        : 'under some pressure';
    return {
      answer: `Based on verified stats, ${teamInn.battingTeam} is ${assessment}: ${teamInn.runs}/${teamInn.wickets} in ${teamInn.overs} overs (CRR ${teamInn.runRate}, ${teamInn.fours} fours, ${teamInn.sixes} sixes, ${teamInn.extras} extras).`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: [
        `${teamInn.battingTeam}: ${teamInn.runs}/${teamInn.wickets} (${teamInn.overs})`,
        `CRR: ${teamInn.runRate}`,
      ],
      source: 'db_grounded_fallback',
    };
  }

  // Top scorer
  if (/(top\s+scorer|most\s+runs|highest\s+scorer|who\s+scored|batter|batsman)/.test(q)) {
    if (stats.batters.length === 0) {
      return {
        answer: 'No deliveries have been bowled yet, so batting statistics are empty.',
        status: 'refused',
        refused: true,
        isPrediction: false,
        citedStats: [],
        source: 'grounded_refusal',
      };
    }
    const top = stats.batters[0];
    return {
      answer: `Current top scorer is ${top.batter} (Innings ${top.inningsNo}) with ${top.runs} runs off ${top.ballsFaced} balls (${top.fours} fours, ${top.sixes} sixes).`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: [`${top.batter}: ${top.runs} (${top.ballsFaced})`, `4s: ${top.fours}, 6s: ${top.sixes}`],
      source: 'db_grounded_fallback',
    };
  }

  // Extras
  if (/(extra|wide|no[- ]ball|bye|leg[- ]bye)/.test(q)) {
    const totalExtras = stats.innings.reduce((s, i) => s + i.extras, 0);
    return {
      answer: `Innings ${currentInn.inningsNo} (${currentInn.battingTeam}) has ${currentInn.extras} extras: ${currentInn.wides} wides, ${currentInn.noBalls} no-balls, ${currentInn.byes} byes, and ${currentInn.legByes} leg byes. Match total extras: ${totalExtras}.`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: [`Extras: ${currentInn.extras}`, `Wides: ${currentInn.wides}`, `No-balls: ${currentInn.noBalls}`],
      source: 'db_grounded_fallback',
    };
  }

  // Highest-scoring over
  if (/(highest|best|biggest|most runs).*(over)|(over).*(most runs|highest)/.test(q)) {
    if (stats.oversBreakdown.length === 0) {
      return {
        answer: 'No deliveries have been bowled yet, so there is no over data to compare.',
        status: 'refused',
        refused: true,
        isPrediction: false,
        citedStats: [],
        source: 'grounded_refusal',
      };
    }
    const topOver = [...stats.oversBreakdown].sort((a, b) => b.runs - a.runs)[0];
    return {
      answer: `The highest-scoring over so far is Innings ${topOver.inningsNo}, Over ${topOver.overNo} with ${topOver.runs} runs (${topOver.wickets} wickets, ${topOver.fours} fours, ${topOver.sixes} sixes).`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: [`Inn ${topOver.inningsNo} Ov ${topOver.overNo}: ${topOver.runs} runs`],
      source: 'db_grounded_fallback',
    };
  }

  // Current score / run rate / boundaries / target / bowler / status
  if (/(four|six|boundar)/.test(q)) {
    return {
      answer: `Innings ${currentInn.inningsNo} (${currentInn.battingTeam}) has ${currentInn.fours} fours and ${currentInn.sixes} sixes (${currentInn.fours + currentInn.sixes} total boundaries).`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: [`Fours: ${currentInn.fours}`, `Sixes: ${currentInn.sixes}`],
      source: 'db_grounded_fallback',
    };
  }

  if (/(bowler|most\s+wickets|wicket)/.test(q)) {
    const top = stats.bowlers[0];
    return {
      answer: `${currentInn.battingTeam} has lost ${currentInn.wickets} wicket${currentInn.wickets === 1 ? '' : 's'}.${
        top ? ` Leading bowler: ${top.bowler} (${top.wickets}/${top.runsConceded} in ${top.overs} overs).` : ''
      }`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: top ? [`${top.bowler}: ${top.wickets}/${top.runsConceded}`] : [],
      source: 'db_grounded_fallback',
    };
  }

  if (/(target|need|required|rrr|chase)/.test(q)) {
    if (!currentInn.target) {
      return {
        answer: `No target has been set yet; ${currentInn.battingTeam} is batting first at ${currentInn.runs}/${currentInn.wickets} (${currentInn.overs} ov).`,
        status: 'fallback',
        refused: false,
        isPrediction: false,
        citedStats: [`Score: ${currentInn.runs}/${currentInn.wickets}`],
        source: 'db_grounded_fallback',
      };
    }
    return {
      answer: `${currentInn.battingTeam} needs ${currentInn.runsNeeded} runs from ${currentInn.ballsRemaining} balls to chase ${currentInn.target} (RRR ${currentInn.requiredRunRate || 'N/A'}).`,
      status: 'fallback',
      refused: false,
      isPrediction: false,
      citedStats: [`Target: ${currentInn.target}`, `Need: ${currentInn.runsNeeded}`],
      source: 'db_grounded_fallback',
    };
  }

  const lastBall = stats.recentBalls[stats.recentBalls.length - 1];
  return {
    answer: `${stats.match.title} at ${stats.match.venue}: ${currentInn.battingTeam} ${currentInn.runs}/${currentInn.wickets} in ${currentInn.overs} overs (CRR ${currentInn.runRate}). At the crease: ${currentInn.striker} & ${currentInn.nonStriker}. Bowler: ${currentInn.bowler}.${
      lastBall ? ` Latest ball (#${lastBall.seq}): ${lastBall.description}` : ''
    }`,
    status: 'fallback',
    refused: false,
    isPrediction: false,
    citedStats: [`Score: ${currentInn.runs}/${currentInn.wickets} (${currentInn.overs})`, `CRR: ${currentInn.runRate}`],
    source: 'db_grounded_fallback',
  };
}

/**
 * Loads persisted per-user conversation history for a match (never leaks other users' data).
 */
async function getConversationHistory(matchId, userId, limit = 50) {
  const matchCheck = await db.query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchCheck.rows.length === 0) {
    throw new HttpError(404, `Match '${matchId}' not found.`);
  }

  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const res = await db.query(
    `SELECT q.id AS question_id,
            q.match_id,
            q.user_id,
            q.parent_question_id,
            q.question_text,
            q.question_type,
            q.snapshot_seq,
            q.created_at AS question_created_at,
            a.id AS answer_id,
            a.answer_text,
            a.status,
            a.source,
            a.is_prediction,
            a.refused,
            a.cited_stats,
            a.model_used,
            a.error_message,
            a.created_at AS answer_created_at
     FROM fan_questions q
     LEFT JOIN ai_answers a ON a.question_id = q.id
     WHERE q.match_id = $1 AND q.user_id = $2
     ORDER BY q.created_at DESC
     LIMIT $3`,
    [matchId, userId, safeLimit]
  );

  return res.rows.reverse().map((r) => ({
    questionId: r.question_id,
    answerId: r.answer_id || null,
    parentQuestionId: r.parent_question_id || null,
    matchId: r.match_id,
    question: r.question_text,
    questionType: r.question_type,
    snapshotSeq: Number(r.snapshot_seq),
    answer: r.answer_text || '',
    status: r.status || 'unavailable',
    source: r.source || 'gemini_unavailable',
    isPrediction: Boolean(r.is_prediction),
    refused: Boolean(r.refused),
    citedStats: Array.isArray(r.cited_stats) ? r.cited_stats : [],
    modelUsed: r.model_used || null,
    errorMessage: r.error_message || null,
    createdAt: r.question_created_at,
  }));
}

/**
 * Admin-only view of all users' fan questions and AI answers for a match.
 */
async function getAllConversationHistory(matchId, limit = 100) {
  const matchCheck = await db.query('SELECT id FROM matches WHERE id = $1', [matchId]);
  if (matchCheck.rows.length === 0) {
    throw new HttpError(404, `Match '${matchId}' not found.`);
  }

  const safeLimit = Math.min(300, Math.max(1, Number(limit) || 100));
  const res = await db.query(
    `SELECT q.id AS question_id,
            q.match_id,
            q.user_id,
            u.name AS user_name,
            u.email AS user_email,
            u.role AS user_role,
            q.parent_question_id,
            q.question_text,
            q.question_type,
            q.snapshot_seq,
            q.created_at AS question_created_at,
            a.id AS answer_id,
            a.answer_text,
            a.status,
            a.source,
            a.is_prediction,
            a.refused,
            a.cited_stats,
            a.model_used,
            a.error_message
     FROM fan_questions q
     INNER JOIN users u ON u.id = q.user_id
     LEFT JOIN ai_answers a ON a.question_id = q.id
     WHERE q.match_id = $1
     ORDER BY q.created_at DESC
     LIMIT $2`,
    [matchId, safeLimit]
  );

  return res.rows.reverse().map((r) => ({
    questionId: r.question_id,
    answerId: r.answer_id || null,
    parentQuestionId: r.parent_question_id || null,
    matchId: r.match_id,
    userId: r.user_id,
    userName: r.user_name,
    userEmail: r.user_email,
    userRole: r.user_role,
    question: r.question_text,
    questionType: r.question_type,
    snapshotSeq: Number(r.snapshot_seq),
    answer: r.answer_text || '',
    status: r.status || 'unavailable',
    source: r.source || 'gemini_unavailable',
    isPrediction: Boolean(r.is_prediction),
    refused: Boolean(r.refused),
    citedStats: Array.isArray(r.cited_stats) ? r.cited_stats : [],
    modelUsed: r.model_used || null,
    errorMessage: r.error_message || null,
    createdAt: r.question_created_at,
  }));
}

async function askMatch(matchId, question, { userId, parentQuestionId = null } = {}) {
  if (!userId) {
    throw new HttpError(401, 'Authentication required to ask the Match AI.');
  }

  const verifiedStats = await getVerifiedMatchStats(matchId);

  // Validate parentQuestionId belongs to the SAME user and match (strict conversation isolation!)
  let validatedParentId = null;
  if (parentQuestionId) {
    const parentRes = await db.query(
      'SELECT id FROM fan_questions WHERE id = $1 AND match_id = $2 AND user_id = $3',
      [parentQuestionId, matchId, userId]
    );
    if (parentRes.rows.length === 0) {
      throw new HttpError(404, 'Referenced follow-up question not found for this user.');
    }
    validatedParentId = parentRes.rows[0].id;
  }

  // Pull this user's recent turns for follow-up context resolution (e.g., "How many balls has he faced?")
  const recentHistory = await getConversationHistory(matchId, userId, 6);
  const conversationContext = recentHistory.map((h) => ({
    questionId: h.questionId,
    question: h.question,
    answer: h.answer,
  }));

  const questionType = classifyQuestion(question, conversationContext.length > 0);
  const questionId = crypto.randomUUID();
  const snapshotSeq = verifiedStats.match.latestSeq;

  // 1. ALWAYS persist the fan's question first — even if Gemini later fails!
  await db.query(
    `INSERT INTO fan_questions (
       id, match_id, user_id, parent_question_id, question_text, question_type, snapshot_seq
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [questionId, matchId, userId, validatedParentId, question.trim(), questionType, snapshotSeq]
  );

  let answerRecord;

  if (questionType === 'unsupported') {
    answerRecord = {
      answer: buildRefusalMessage(verifiedStats.match),
      status: 'refused',
      refused: true,
      isPrediction: false,
      citedStats: [],
      source: 'grounded_refusal',
      modelUsed: null,
      errorMessage: null,
    };
  } else if (geminiService.getGeminiRuntimeStats().commentaryCooldownActive) {
    // Short-circuit ALL question types while Gemini is already in HTTP 429 cooldown:
    // serves verified FAQ / live PostgreSQL stats / honest unavailable immediately
    // with ZERO repeated doomed Gemini API calls or backoff delays!
    const fb = answerFallback(
      question.trim(),
      questionType,
      verifiedStats,
      conversationContext,
      {
        status: 429,
        reason: 'http_429',
        error: 'Gemini API rate limit reached (HTTP 429). Serving while in cooldown.',
      }
    );
    answerRecord = {
      answer: fb.answer,
      status: fb.status,
      refused: fb.refused,
      isPrediction: fb.isPrediction,
      citedStats: fb.citedStats,
      source: fb.source,
      modelUsed: null,
      errorMessage:
        fb.source === 'cricket_faq_fallback'
          ? 'Served from Cricket FAQ while Gemini is in HTTP 429 cooldown.'
          : fb.errorMessage || 'Skipped Gemini call during HTTP 429 cooldown.',
    };
  } else {
    // 2. Call Gemini API (HIGH priority — preempts optional commentary; cached & deduplicated)
    const aiRes = await geminiService.askGeminiQuestion({
      question: question.trim(),
      questionType,
      verifiedStats: questionType === 'general' ? null : verifiedStats,
      conversationContext,
      matchId,
      snapshotSeq,
    });

    if (aiRes.ok) {
      answerRecord = {
        answer: aiRes.answer,
        status: aiRes.refused ? 'refused' : 'generated',
        refused: aiRes.refused,
        isPrediction: aiRes.isPrediction,
        citedStats: aiRes.citedStats,
        source: aiRes.source,
        modelUsed: aiRes.model,
        errorMessage: null,
      };
    } else {
      // 3. Gemini unavailable or errored -> preserve question & provide honest fallback / unavailable status
      const fb = answerFallback(question.trim(), questionType, verifiedStats, conversationContext, aiRes);
      answerRecord = {
        answer: fb.answer,
        status: fb.status,
        refused: fb.refused,
        isPrediction: fb.isPrediction,
        citedStats: fb.citedStats,
        source: fb.source,
        modelUsed: aiRes.model || null,
        errorMessage: aiRes.error || fb.errorMessage || null,
      };
    }
  }

  const answerId = crypto.randomUUID();
  await db.query(
    `INSERT INTO ai_answers (
       id, question_id, match_id, user_id, answer_text, status,
       source, is_prediction, refused, cited_stats, model_used, error_message
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12)`,
    [
      answerId,
      questionId,
      matchId,
      userId,
      answerRecord.answer,
      answerRecord.status,
      answerRecord.source,
      answerRecord.isPrediction,
      answerRecord.refused,
      JSON.stringify(answerRecord.citedStats),
      answerRecord.modelUsed,
      answerRecord.errorMessage,
    ]
  );

  return {
    questionId,
    answerId,
    parentQuestionId: validatedParentId,
    matchId,
    question: question.trim(),
    questionType,
    answer: answerRecord.answer,
    status: answerRecord.status,
    source: answerRecord.source,
    isPrediction: answerRecord.isPrediction,
    refused: answerRecord.refused,
    citedStats: answerRecord.citedStats,
    modelUsed: answerRecord.modelUsed,
    errorMessage: answerRecord.errorMessage,
    snapshotSeq,
  };
}

module.exports = {
  classifyQuestion,
  isClearlyUnsupported,
  getVerifiedMatchStats,
  getConversationHistory,
  getAllConversationHistory,
  askMatch,
};
