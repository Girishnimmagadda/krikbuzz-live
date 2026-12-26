const { moderateTextWithGemini } = require('./gemini.service');
const { isGreeting } = require('./cricketKnowledge.service');

// Deterministic safety filter covering severe profanity, hate speech, harassment, and threats.
// Guarantees abusive messages are blocked with HTTP 422 even if Gemini API key is unset or unavailable.
const BLOCKED_PATTERNS = [
  { regex: /\b(idiot|moron|stupid\s+bastard|dumbass|loser\s+trash)\b/i, reason: 'Harassment or personal insult detected.' },
  { regex: /\b(fuck|fucking|fucker|shithead|bitch|asshole|bastard|dickhead|motherfucker|cunt)\b/i, reason: 'Abusive or profane language detected.' },
  { regex: /\b(kill\s+yourself|kys|go\s+die|i\s+will\s+kill|murder\s+you|hurt\s+you|beat\s+you\s+up)\b/i, reason: 'Threat or self-harm encouragement detected.' },
  { regex: /\b(hate\s+you\s+all|scum|terrorist\s+fan|trash\s+human|go\s+back\s+to)\b/i, reason: 'Hate speech or abusive harassment detected.' },
  { regex: /\b(nigger|faggot|retard|slut|whore)\b/i, reason: 'Hate speech or derogatory slur detected.' },
];

function checkLocalFilter(text) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  for (const rule of BLOCKED_PATTERNS) {
    if (rule.regex.test(normalized)) {
      return { blocked: true, reason: rule.reason, source: 'local_filter' };
    }
  }
  return { blocked: false, reason: null, source: 'local_filter' };
}

async function moderateMessage(text) {
  // Always apply deterministic local safety check first (fast + catches obvious abuse)
  const localVerdict = checkLocalFilter(text);
  if (localVerdict.blocked) {
    return localVerdict;
  }

  // Fast path: skip unnecessary Gemini API call for harmless greetings (saves quota & latency)
  if (isGreeting(text)) {
    return { blocked: false, reason: null, source: 'greeting_allow' };
  }

  // Consult Gemini AI for nuanced context when API key is configured
  const aiVerdict = await moderateTextWithGemini(text);
  if (aiVerdict) {
    return aiVerdict;
  }

  return localVerdict;
}

module.exports = { moderateMessage, checkLocalFilter };
