/**
 * Pure cricket scoring engine for Krikbuzz Live.
 * Handles runs, wickets, wides, no-balls, byes, leg byes, legal delivery tracking,
 * strike rotation, over transitions, and innings/match completion logic.
 */

const SQUADS = {
  India: {
    batters: [
      'R. Sharma',
      'V. Kohli',
      'S. Yadav',
      'S. Gill',
      'H. Pandya',
      'R. Pant',
      'R. Jadeja',
      'A. Patel',
      'J. Bumrah',
      'M. Siraj',
      'K. Yadav',
    ],
    bowlers: ['J. Bumrah', 'M. Siraj', 'H. Pandya', 'K. Yadav', 'A. Patel'],
  },
  Australia: {
    batters: [
      'T. Head',
      'M. Marsh',
      'S. Smith',
      'G. Maxwell',
      'M. Stoinis',
      'T. David',
      'J. Inglis',
      'P. Cummins',
      'M. Starc',
      'A. Zampa',
      'J. Hazlewood',
    ],
    bowlers: ['P. Cummins', 'M. Starc', 'J. Hazlewood', 'A. Zampa', 'G. Maxwell'],
  },
};

const WICKET_TYPES = ['Bowled', 'Caught', 'LBW', 'Caught Behind'];

function getSquad(teamName) {
  return (
    SQUADS[teamName] || {
      batters: [
        `${teamName} Opener 1`,
        `${teamName} Opener 2`,
        `${teamName} Batter 3`,
        `${teamName} Batter 4`,
        `${teamName} Batter 5`,
        `${teamName} Batter 6`,
        `${teamName} Batter 7`,
        `${teamName} Batter 8`,
        `${teamName} Batter 9`,
        `${teamName} Batter 10`,
        `${teamName} Batter 11`,
      ],
      bowlers: [
        `${teamName} Bowler 1`,
        `${teamName} Bowler 2`,
        `${teamName} Bowler 3`,
        `${teamName} Bowler 4`,
        `${teamName} Bowler 5`,
      ],
    }
  );
}

function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const balls = legalBalls % 6;
  return `${completed}.${balls}`;
}

function pickNextBatter(teamName, currentWickets, striker, nonStriker) {
  const { batters } = getSquad(teamName);
  const nextIndex = Math.min(currentWickets + 1, batters.length - 1);
  const candidate = batters[nextIndex];
  if (candidate !== striker && candidate !== nonStriker) return candidate;
  return batters.find((b) => b !== striker && b !== nonStriker) || candidate;
}

function pickNextBowler(teamName, completedOvers, currentBowler) {
  const { bowlers } = getSquad(teamName);
  const next = bowlers[completedOvers % bowlers.length];
  if (next === currentBowler && bowlers.length > 1) {
    return bowlers[(completedOvers + 1) % bowlers.length];
  }
  return next;
}

/**
 * Generates a realistic random T20-style delivery outcome.
 */
function generateRandomOutcome() {
  const roll = Math.random();

  if (roll < 0.24) return { eventType: 'run', runsOffBat: 0, extraRuns: 0, isWicket: false };
  if (roll < 0.50) return { eventType: 'run', runsOffBat: 1, extraRuns: 0, isWicket: false };
  if (roll < 0.60) return { eventType: 'run', runsOffBat: 2, extraRuns: 0, isWicket: false };
  if (roll < 0.63) return { eventType: 'run', runsOffBat: 3, extraRuns: 0, isWicket: false };
  if (roll < 0.75) return { eventType: 'run', runsOffBat: 4, extraRuns: 0, isWicket: false };
  if (roll < 0.82) return { eventType: 'run', runsOffBat: 6, extraRuns: 0, isWicket: false };
  if (roll < 0.88) {
    return {
      eventType: 'wicket',
      runsOffBat: 0,
      extraRuns: 0,
      isWicket: true,
      wicketType: WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)],
    };
  }
  if (roll < 0.92) return { eventType: 'wide', runsOffBat: 0, extraRuns: 1, isWicket: false };
  if (roll < 0.95) {
    const batRuns = Math.random() < 0.35 ? 1 : 0;
    return { eventType: 'no_ball', runsOffBat: batRuns, extraRuns: 1, isWicket: false };
  }
  if (roll < 0.975) return { eventType: 'bye', runsOffBat: 0, extraRuns: 1, isWicket: false };
  return { eventType: 'leg_bye', runsOffBat: 0, extraRuns: 1, isWicket: false };
}

/**
 * Normalizes and validates an incoming delivery outcome (random or admin-forced).
 */
function normalizeOutcome(raw) {
  const input = raw || generateRandomOutcome();
  const eventType = input.eventType || 'run';

  let runsOffBat = Number.isInteger(input.runsOffBat) ? input.runsOffBat : 0;
  let extraRuns = Number.isInteger(input.extraRuns) ? input.extraRuns : 0;
  let isWicket = Boolean(input.isWicket || eventType === 'wicket');
  let wicketType = input.wicketType || null;

  switch (eventType) {
    case 'run':
      runsOffBat = Math.min(6, Math.max(0, runsOffBat));
      extraRuns = 0;
      isWicket = false;
      wicketType = null;
      break;
    case 'wicket':
      runsOffBat = Math.min(2, Math.max(0, runsOffBat));
      extraRuns = 0;
      isWicket = true;
      wicketType = wicketType || 'Caught';
      break;
    case 'wide':
      runsOffBat = 0;
      extraRuns = Math.max(1, extraRuns || 1);
      isWicket = false;
      wicketType = null;
      break;
    case 'no_ball':
      runsOffBat = Math.min(6, Math.max(0, runsOffBat));
      extraRuns = Math.max(1, extraRuns || 1);
      isWicket = false;
      wicketType = null;
      break;
    case 'bye':
      runsOffBat = 0;
      extraRuns = Math.min(4, Math.max(1, extraRuns || 1));
      isWicket = false;
      wicketType = null;
      break;
    case 'leg_bye':
      runsOffBat = 0;
      extraRuns = Math.min(4, Math.max(1, extraRuns || 1));
      isWicket = false;
      wicketType = null;
      break;
    default:
      throw new Error(`Unsupported delivery eventType: ${eventType}`);
  }

  return { eventType, runsOffBat, extraRuns, isWicket, wicketType };
}

function buildDescription({ bowler, batter, outcome }) {
  const { eventType, runsOffBat, extraRuns, isWicket, wicketType } = outcome;
  if (isWicket) {
    return `${bowler} to ${batter}: WICKET! ${wicketType || 'Out'}!`;
  }
  if (eventType === 'wide') {
    return `${bowler} to ${batter}: Wide ball (+${extraRuns} extra).`;
  }
  if (eventType === 'no_ball') {
    return runsOffBat > 0
      ? `${bowler} to ${batter}: No ball! Plus ${runsOffBat} off the bat.`
      : `${bowler} to ${batter}: No ball! (+${extraRuns} extra).`;
  }
  if (eventType === 'bye') {
    return `${bowler} to ${batter}: ${extraRuns} bye${extraRuns > 1 ? 's' : ''}.`;
  }
  if (eventType === 'leg_bye') {
    return `${bowler} to ${batter}: ${extraRuns} leg bye${extraRuns > 1 ? 's' : ''}.`;
  }
  if (runsOffBat === 0) return `${bowler} to ${batter}: Dot ball, no run.`;
  if (runsOffBat === 4) return `${bowler} to ${batter}: FOUR! Driven cleanly to the boundary.`;
  if (runsOffBat === 6) return `${bowler} to ${batter}: SIX! Launched high over the ropes!`;
  return `${bowler} to ${batter}: ${runsOffBat} run${runsOffBat > 1 ? 's' : ''}.`;
}

/**
 * Pure transition function: given current innings state, match config, and normalized outcome,
 * computes exact ball metadata, updated innings counters, strike/bowler updates, and
 * innings/match completion transitions.
 */
function applyDelivery({ match, innings, rawOutcome }) {
  const outcome = normalizeOutcome(rawOutcome);
  const { eventType, runsOffBat, extraRuns, isWicket, wicketType } = outcome;

  const isLegal = eventType !== 'wide' && eventType !== 'no_ball';
  const totalRuns = runsOffBat + extraRuns;

  const prevLegalBalls = innings.legal_balls;
  const overNo = Math.floor(prevLegalBalls / 6) + 1;
  const ballInOver = (prevLegalBalls % 6) + 1;

  const newLegalBalls = isLegal ? prevLegalBalls + 1 : prevLegalBalls;
  const newRuns = innings.runs + totalRuns;
  const newWickets = isWicket ? Math.min(10, innings.wickets + 1) : innings.wickets;

  const newExtras = innings.extras + extraRuns;
  const newWides = innings.wides + (eventType === 'wide' ? extraRuns : 0);
  const newNoBalls = innings.no_balls + (eventType === 'no_ball' ? extraRuns : 0);
  const newByes = innings.byes + (eventType === 'bye' ? extraRuns : 0);
  const newLegByes = innings.leg_byes + (eventType === 'leg_bye' ? extraRuns : 0);
  const newFours = innings.fours + (runsOffBat === 4 ? 1 : 0);
  const newSixes = innings.sixes + (runsOffBat === 6 ? 1 : 0);

  const oversAfter = formatOvers(newLegalBalls);
  const batter = innings.striker;
  const bowler = innings.bowler;

  let nextStriker = innings.striker;
  let nextNonStriker = innings.non_striker;
  let nextBowler = innings.bowler;

  if (isWicket && newWickets < 10) {
    nextStriker = pickNextBatter(
      innings.batting_team,
      newWickets,
      innings.striker,
      innings.non_striker
    );
  } else {
    // Rotate strike on odd running runs (off bat, bye, leg bye; wide extras >= 2 odd also swap)
    const runsForRotation =
      eventType === 'run' || eventType === 'no_ball'
        ? runsOffBat
        : eventType === 'bye' || eventType === 'leg_bye'
        ? extraRuns
        : eventType === 'wide'
        ? Math.max(0, extraRuns - 1)
        : 0;
    if (runsForRotation % 2 === 1) {
      [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
    }
  }

  const overCompleted = isLegal && newLegalBalls % 6 === 0;
  if (overCompleted) {
    [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
    const completedOvers = Math.floor(newLegalBalls / 6);
    nextBowler = pickNextBowler(innings.bowling_team, completedOvers, innings.bowler);
  }

  const maxLegalBalls = match.overs_per_innings * 6;
  const targetChased = Boolean(innings.target && newRuns >= innings.target);
  const inningsCompleted = newWickets >= 10 || newLegalBalls >= maxLegalBalls || targetChased;

  const description = buildDescription({ bowler, batter, outcome });

  return {
    ball: {
      inningsNo: innings.innings_no,
      overNo,
      ballInOver,
      isLegal,
      eventType,
      runsOffBat,
      extraRuns,
      totalRuns,
      isWicket,
      wicketType,
      batter,
      bowler,
      description,
      teamRunsAfter: newRuns,
      wicketsAfter: newWickets,
      oversAfter,
    },
    inningsUpdate: {
      runs: newRuns,
      wickets: newWickets,
      legalBalls: newLegalBalls,
      extras: newExtras,
      wides: newWides,
      noBalls: newNoBalls,
      byes: newByes,
      legByes: newLegByes,
      fours: newFours,
      sixes: newSixes,
      striker: nextStriker,
      nonStriker: nextNonStriker,
      bowler: nextBowler,
      status: inningsCompleted ? 'completed' : 'in_progress',
    },
    overCompleted,
    inningsCompleted,
    targetChased,
  };
}

module.exports = {
  SQUADS,
  getSquad,
  formatOvers,
  generateRandomOutcome,
  normalizeOutcome,
  applyDelivery,
};
