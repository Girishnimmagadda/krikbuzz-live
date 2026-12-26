/**
 * Typo-tolerant cricket knowledge & FAQ fallback service.
 * IMPORTANT:
 * - Used ONLY when Gemini AI is unavailable (e.g., HTTP 429 / timeout / missing key)
 *   OR for fast instant greeting/FAQ chat replies.
 * - NEVER invents current live match scores, playing XI, or changing real-world captaincy/stats.
 * - Always returns explicit source: 'cricket_faq_fallback' or 'greeting' so callers NEVER
 *   claim Gemini generated the answer.
 */

// Common spelling mistake normalization for natural fan chat queries
// Every alternation MUST be wrapped in (?:...) inside \b...\b so partial words never corrupt!
const TYPO_MAP = [
  [/\b(?:crcket|cricet|crickett|criket|crckt)\b/gi, 'cricket'],
  [/\b(?:captn|captian|captin|cptain|captan)\b/gi, 'captain'],
  [/\b(?:batsmn|batsmen|batmsn|batter)\b/gi, 'batsman'],
  [/\b(?:bowlr|bolwer|bwl)\b/gi, 'bowler'],
  [/\b(?:fav|favrt|favurite|favorite|faverite)\b/gi, 'favourite'],
  [/\b(?:scroe|scroes|scor|skore)\b/gi, 'score'],
  [/\b(?:wkt|wkts|wiket|wcket|wickt)\b/gi, 'wicket'],
  [/\b(?:lwb|l\.b\.w\.?)\b/gi, 'lbw'],
  [/\b(?:sixx|sixs|6s)\b/gi, 'six'],
  [/\b(?:fours|4s)\b/gi, 'four'],
  [/\b(?:khli|kholi|kohil)\b/gi, 'kohli'],
  [/\b(?:rohti|rohith)\b/gi, 'rohit'],
  [/\b(?:dhni|m\.s\.?\s*dhoni|thala)\b/gi, 'dhoni'],
  [/\b(?:sachn|tendulkr)\b/gi, 'sachin'],
  [/\b(?:umpyre|umpir)\b/gi, 'umpire'],
  [/\b(?:turnament|tournamnt)\b/gi, 'tournament'],
  [/\b(?:wrold\s*cup|wrld\s*cup)\b/gi, 'world cup'],
  [/\b(?:pwrplay|power\s*play)\b/gi, 'powerplay'],
  [/\bsuperover\b/gi, 'super over'],
  [/\b(?:hatrick|hat\s*trick)\b/gi, 'hat-trick'],
  [/\b(?:wot|wht|wat)\b/gi, 'what'],
  [/\b(?:helo|hlo|hiii+|heyy+)\b/gi, 'hello'],
  [/\b(?:nmaste|namstey)\b/gi, 'namaste'],
  [/\b(?:playr|plyr)\b/gi, 'player'],
  [/\bindia\s+capt\b/gi, 'india captain'],
];

function normalizeText(raw) {
  let text = String(raw || '').toLowerCase().replace(/[^\w\s?.'-]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [rx, replacement] of TYPO_MAP) {
    text = text.replace(rx, replacement);
  }
  return text.replace(/\s+/g, ' ').trim();
}

const GREETING_RESPONSES = [
  'Hey there! Welcome to Krikbuzz Live — enjoying the match? Ask me about the live score, rules, or players anytime!',
  'Hello! Great to have you in the match chat. Feel free to ask about the current score, top scorer, or any cricket rule.',
  'Namaste! Glad you joined the live commentary room. Ask anything about the match or cricket!',
];

let lastGreetingIdx = -1;

function pickGreetingReply() {
  lastGreetingIdx = (lastGreetingIdx + 1) % GREETING_RESPONSES.length;
  return GREETING_RESPONSES[lastGreetingIdx];
}

function isGreeting(rawText) {
  const n = normalizeText(rawText).replace(/[!?.,]/g, '').trim();
  return /^(hi|hello|hey|namaste|good morning|good afternoon|good evening|yo|sup|hola|hi there|hello there|hi everyone|hello everyone)$/.test(
    n
  );
}

const CRICKET_FAQ_ENTRIES = [
  {
    id: 'what_is_cricket',
    patterns: [
      /^\s*(?:what is cricket|explain cricket|about cricket|tell me about cricket)(?:\s+basics|\s+sport|\s+game)?[.?!]*$/i,
      /\b(how is cricket played|cricket basics)\b/i,
    ],
    answer:
      'Cricket is a bat-and-ball sport played between two teams of 11 players on an oval field with a 22-yard pitch in the center. One team bats to score runs while the other bowls and fields to take wickets and restrict runs. The team with the most runs wins.',
    topic: 'Cricket Basics',
  },
  {
    id: 'rules_overview',
    patterns: [/\b(cricket rules|rules of cricket|how to play cricket|basic rules)\b/i],
    answer:
      'Basic cricket rules: Each innings has a set number of overs (6 legal balls per over) or ends at 10 wickets. Batters score by running between wickets or hitting boundaries (4 along the ground, 6 over the rope). Bowlers dismiss batters via bowled, caught, LBW, run out, stumped, and more.',
    topic: 'Cricket Rules',
  },
  {
    id: 'test_vs_odi',
    patterns: [/\b(difference between test and odi|test vs odi|odi vs test|compare test and odi)\b/i],
    answer:
      'Test cricket vs ODI cricket: Test matches last up to 5 days with a red ball, unlimited overs (90 overs/day), white clothing, and 2 innings per team. ODIs (One Day Internationals) finish in 1 day with a white ball, 50 overs per side, colored kits, fielding powerplays, and 1 innings per team.',
    topic: 'Test vs ODI',
  },
  {
    id: 'formats',
    patterns: [/\b(formats|t20|odi|test cricket|test match|one day international|difference between t20)\b/i],
    answer:
      'Cricket has three main international formats: Test cricket (up to 5 days, red ball, two innings per team), ODI (One Day International, 50 overs per side), and T20 (Twenty20, 20 overs per side — the fastest and highest-scoring format).',
    topic: 'Cricket Formats',
  },
  {
    id: 'lbw',
    patterns: [/\b(what is lbw|explain lbw|lbw rule|leg before wicket|\blbw\b)\b/i],
    answer:
      'LBW (Leg Before Wicket) means a batter is out if a legal ball hits their leg or body before the bat and would have gone on to hit the stumps (subject to pitching, impact line, and whether a shot was offered).',
    topic: 'LBW Rule',
  },
  {
    id: 'six',
    patterns: [/\b(what is a six|what is six|explain six|how many runs for a six|sixer|maximum)\b/i],
    answer:
      'A six is scored when the batter hits the ball directly over the boundary rope in the air without it touching the ground first, awarding 6 runs to both the batter and the team.',
    topic: 'Six (Boundary)',
  },
  {
    id: 'four',
    patterns: [/\b(what is a four|what is four|explain four|boundary four)\b/i],
    answer:
      'A four is scored when the batter hits the ball and it touches the ground before crossing or touching the boundary rope, adding 4 runs to the score.',
    topic: 'Four (Boundary)',
  },
  {
    id: 'wide',
    patterns: [/\b(what is (?:a |an )?wide(?:[- ]ball)?|wide[- ]ball rule|explain (?:a )?wide(?:[- ]ball)?)\b/i],
    answer:
      'A wide is called when the bowler delivers the ball too far outside the batter\'s normal reach. It adds 1 extra run to the batting team and does NOT count as a legal delivery — the ball must be re-bowled.',
    topic: 'Wide Ball',
  },
  {
    id: 'no_ball',
    patterns: [/\b(what is (?:a |an )?no[- ]ball|no[- ]ball rule|free hit|explain (?:a |an )?no[- ]ball|\bno[- ]ball\b)\b/i],
    answer:
      'A no-ball is an illegal delivery (such as overstepping the front crease or a dangerous waist-high full toss). It adds 1 extra run (plus any runs scored off the bat), does NOT count as a legal ball, and in T20/ODI cricket typically awards a Free Hit on the next ball.',
    topic: 'No-Ball & Free Hit',
  },
  {
    id: 'bye_leg_bye',
    patterns: [/\b(bye|leg[- ]bye|extras in cricket|what are extras)\b/i],
    answer:
      'Extras are runs scored without touching the bat: Wides and No-balls (illegal deliveries, must be re-bowled), Byes (legal ball passes batter and keeper), and Leg Byes (legal ball deflects off the batter\'s body/pad while attempting a shot or avoiding injury).',
    topic: 'Extras',
  },
  {
    id: 'over',
    patterns: [/\b(what is an over|how many balls in an over|explain over)\b/i],
    answer:
      'An over consists of 6 legal deliveries bowled by the same bowler from one end of the pitch. Wides and no-balls do not count toward the 6 legal balls. After an over, the next over is bowled by a different bowler from the opposite end.',
    topic: 'Overs',
  },
  {
    id: 'powerplay',
    patterns: [/\b(powerplay|fielding restriction)\b/i],
    answer:
      'A Powerplay is a phase of limited-overs cricket with strict fielding restrictions (in T20s, overs 1–6 allow only 2 fielders outside the 30-yard circle), encouraging aggressive batting.',
    topic: 'Powerplay',
  },
  {
    id: 'drs',
    patterns: [/\b(drs|decision review|third umpire|ultraedge|hawk[- ]eye)\b/i],
    answer:
      'DRS (Decision Review System) allows teams to challenge on-field umpire decisions using ball-tracking (Hawk-Eye) and edge detection (UltraEdge/Snicko) reviewed by the third umpire.',
    topic: 'DRS',
  },
  {
    id: 'dls',
    patterns: [/\b(dls|duckworth|rain rule)\b/i],
    answer:
      'The DLS (Duckworth-Lewis-Stern) method calculates fair revised target scores in rain-interrupted limited-overs cricket based on remaining overs and wickets in hand.',
    topic: 'DLS Method',
  },
  {
    id: 'super_over',
    patterns: [/\b(super over|tie breaker|match tied)\b/i],
    answer:
      'A Super Over is a one-over-per-side tie-breaker played when a T20 or ODI match ends in a tie. Each team bats 6 legal balls (losing 2 wickets ends their Super Over innings).',
    topic: 'Super Over',
  },
  {
    id: 'hat_trick',
    patterns: [/\b(hat[- ]trick|three wickets in a row)\b/i],
    answer:
      'A hat-trick happens when a bowler takes 3 wickets off 3 consecutive legal deliveries (even across two overs or innings in Test cricket).',
    topic: 'Hat-Trick',
  },
  {
    id: 'duck_century',
    patterns: [/\b(what is a duck|golden duck|what is a century|half century|fifty|hundred)\b/i],
    answer:
      'A "duck" means a batter is dismissed for 0 runs (golden duck = out on the very first ball faced). A half-century is 50+ runs, and a century is 100+ runs in a single innings.',
    topic: 'Batting Milestones',
  },
  {
    id: 'yorker_bouncer',
    patterns: [/\b(yorker|bouncer|googly|doosra|swing bowling|spin bowling)\b/i],
    answer:
      'A yorker pitches right near the batter\'s feet/base of the stumps; a bouncer pitches short to rise near chest/head height; a googly is a leg-spinner\'s delivery that turns the opposite way (into a right-hander).',
    topic: 'Bowling Deliveries',
  },
  {
    id: 'india_captain',
    patterns: [
      /\b(captain of (?:the )?india(?:n)?(?: cricket)?(?: team)?)\b/i,
      /\b(india(?:n)? (?:cricket )?(?:team )?captain)\b/i,
      /\b(team india(?:'s|s)? captain)\b/i,
      /\b(who (?:is |captains )(?:the )?india(?:n)?(?: cricket)?(?: team)?(?:'s|s)? captain)\b/i,
      /\b(who captains india)\b/i,
    ],
    answer:
      'Which format do you mean — Test, ODI, or T20I? India\'s captain can differ across formats and change between series, and real-time international squad appointments are not stored in our match database. To avoid inventing or giving an outdated name, check the official ICC/BCCI team sheet for the specific format.',
    topic: 'Team India Captaincy',
  },
  {
    id: 'best_batsman',
    patterns: [/\b(best batsman|greatest batsman|who is the best batsman|top batsman in the world|goat)\b/i],
    answer:
      'Who is the greatest batsman is subjective and depends on format and era! Widely admired legends include Don Bradman (highest Test average), Sachin Tendulkar (most international runs & 100 centuries), Virat Kohli (modern ODI/chase icon), and Rohit Sharma (white-ball power hitter). For the live match top scorer here, ask "Who scored the most runs?".',
    topic: 'Cricket Legends (Subjective)',
  },
  {
    id: 'best_bowler',
    patterns: [/\b(best bowler|greatest bowler|who is the best bowler|top bowler in the world)\b/i],
    answer:
      'Choosing the "best bowler" is subjective — it depends on format, pitch conditions, and role (pace vs spin). All-time greats include Muttiah Muralitharan and Shane Warne (spin), Wasim Akram, Glenn McGrath, and Dale Steyn (pace), while modern standouts include Jasprit Bumrah and Pat Cummins. For this live match, ask about the current leading bowler!',
    topic: 'Bowling Legends (Subjective)',
  },
  {
    id: 'biggest_fan',
    patterns: [/\b(biggest fan|who is your biggest fan|are you a fan|who do you support)\b/i],
    answer:
      'Cricket itself is the real winner here — I cheer for great shots, fiery spells, and nail-biting finishes! Every fan in this chat counts as a top supporter.',
    topic: 'Fan Banter',
  },
  {
    id: 'favourite_player',
    patterns: [/\b(favourite player|who is your favourite|best cricketer|favorite cricketer)\b/i],
    answer:
      'Tough pick — every fan has a hero! You can\'t go wrong with Sachin Tendulkar\'s class, MS Dhoni\'s calm finishes, Virat Kohli\'s intensity, Jasprit Bumrah\'s yorkers, or Rohit Sharma\'s effortless sixes. Who\'s your favourite?',
    topic: 'Fan Banter',
  },
  {
    id: 'player_kohli',
    patterns: [/\b(virat kohli|kohli)\b/i],
    answer:
      'Virat Kohli is an iconic Indian top-order batter celebrated for chasing totals under pressure, sharp fitness, and prolific scoring across Tests, ODIs, and T20Is. I don\'t store live career totals here (to avoid inventing outdated numbers), so check official ICC stats for exact career figures — or ask about the live demo match score!',
    topic: 'Virat Kohli',
  },
  {
    id: 'player_rohit',
    patterns: [/\b(rohit sharma|rohit)\b/i],
    answer:
      'Rohit Sharma is an Indian opening batter known as the "Hitman" for effortless six-hitting and big scores in limited-overs cricket. Check official ICC stats for up-to-date career totals — or ask about the live match right here!',
    topic: 'Rohit Sharma',
  },
  {
    id: 'player_dhoni',
    patterns: [/\b(ms dhoni|dhoni)\b/i],
    answer:
      'MS Dhoni is a legendary Indian wicketkeeper-batter and former captain, famous for calm match finishing and leading India to major ICC trophies. Check official ICC stats for career numbers — or ask about our live match!',
    topic: 'MS Dhoni',
  },
  {
    id: 'player_sachin',
    patterns: [/\b(sachin)\b/i],
    answer:
      'Sachin Tendulkar ("The Master Blaster") is one of cricket\'s greatest batters, holding iconic international records including 100 international centuries. For live demo match stats, ask "What is the current score?".',
    topic: 'Sachin Tendulkar',
  },
  {
    id: 'famous_players',
    patterns: [/\b(jasprit bumrah|bumrah|pat cummins|cummins|travis head|glenn maxwell)\b/i],
    answer:
      'That\'s one of cricket\'s standout modern players! I don\'t keep live career totals in this match database (to avoid inventing outdated numbers), so check official ICC stats for career records — or ask about the live match score and players right here!',
    topic: 'Players',
  },
  {
    id: 'tournaments',
    patterns: [/\b(ipl|indian premier league|world cup|champions trophy|ashes|t20 world cup|wtc|world test championship|bcci|icc)\b/i],
    answer:
      'Major cricket competitions include the ICC Cricket World Cup (ODI), ICC T20 World Cup, ICC World Test Championship (WTC), Champions Trophy, The Ashes (England vs Australia), and franchise T20 leagues like the IPL (Indian Premier League).',
    topic: 'Tournaments',
  },
  {
    id: 'records',
    patterns: [/\b(cricket records|world record|most centuries|highest score|most wickets)\b/i],
    answer:
      'Famous all-time cricket milestones include Sachin Tendulkar\'s 100 international centuries and Muttiah Muralitharan\'s 800 Test wickets. For live match records in this demo game, ask "Who scored the most runs?" or "What was the highest-scoring over?".',
    topic: 'Cricket Records',
  },
  {
    id: 'teams',
    patterns: [/\b(cricket teams|indian team|team india|australian team|england team|which countries play cricket)\b/i],
    answer:
      'Top international cricket nations include India, Australia, England, New Zealand, South Africa, Pakistan, Sri Lanka, West Indies, Bangladesh, and Afghanistan — plus many growing Associate nations governed by the ICC.',
    topic: 'Cricket Teams',
  },
];

/**
 * Checks whether a question looks cricket-related (to decide FAQ fallback vs non-cricket message).
 */
function isCricketTopic(rawText) {
  const n = normalizeText(rawText);
  return /\b(cricket|match|ball|bat|batting|batter|batsman|bowler|bowling|wicket|over|run|runs|score|run rate|crr|rrr|chasing|target|striker|crease|six|four|lbw|wide|no[- ]ball|bye|extra|inning|innings|stump|pitch|umpire|captain|team|india|australia|england|ipl|world cup|t20|odi|test|ashes|icc|bcci|player|kohli|rohit|dhoni|sachin|bumrah|cummins|maxwell|head|drs|dls|powerplay|yorker|bouncer|googly|duck|century|fifty|hat[- ]trick|super over|tournament|record|free hit)\b/i.test(
    n
  );
}

function lookupCricketFaq(rawText) {
  const n = normalizeText(rawText);
  for (const entry of CRICKET_FAQ_ENTRIES) {
    if (entry.patterns.some((rx) => rx.test(n))) {
      return {
        matched: true,
        id: entry.id,
        topic: entry.topic,
        answer: entry.answer,
        source: 'cricket_faq_fallback',
      };
    }
  }
  return { matched: false };
}

module.exports = {
  normalizeText,
  isGreeting,
  pickGreetingReply,
  isCricketTopic,
  lookupCricketFaq,
};
