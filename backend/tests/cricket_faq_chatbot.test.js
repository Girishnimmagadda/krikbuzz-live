const http = require('http');
const request = require('supertest');
const WebSocket = require('ws');
const createApp = require('../src/app');
const { resetAndSeed, teardown, db } = require('./setup');
const { attachWebSocketServer } = require('../src/ws/wsServer');
const simulatorService = require('../src/services/simulator.service');
const chatService = require('../src/services/chat.service');
const chatBotService = require('../src/services/chatBot.service');
const geminiService = require('../src/services/gemini.service');

let app;
let server;
let wsManager;
let wsUrl;
let satya;
let priya;
const originalFetch = global.fetch;

async function signup(name, email) {
  const res = await request(app).post('/api/auth/signup').send({
    name,
    email,
    password: 'Password123!',
  });
  expect(res.status).toBe(201);
  return { token: res.body.token, user: res.body.user };
}

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}/ws?matchId=demo&since=0&token=${encodeURIComponent(token)}`);
    const chats = [];
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'chat') chats.push(m.message);
    });
    ws.once('open', () => resolve({ ws, chats }));
    ws.once('error', reject);
  });
}

beforeAll(async () => {
  await resetAndSeed();
  app = createApp();
  server = http.createServer(app);
  wsManager = attachWebSocketServer(server);
  await new Promise((resolve) => server.listen(0, resolve));
  wsUrl = `ws://127.0.0.1:${server.address().port}`;

  satya = await signup('Satya', 'satya_qa@example.com');
  priya = await signup('Priya', 'priya_qa@example.com');
});

afterAll(async () => {
  global.fetch = originalFetch;
  delete process.env.GEMINI_API_KEY;
  await simulatorService.stopAllSimulators();
  wsManager.close();
  await new Promise((resolve) => server.close(resolve));
  await teardown();
});

beforeEach(async () => {
  global.fetch = originalFetch;
  process.env.GEMINI_API_KEY = 'fake-quota-exhausted-key';
  process.env.AI_BACKOFF_BASE_MS = '15';
  process.env.AI_COOLDOWN_ON_429_MS = '10000';
  process.env.CHAT_BOT_ENABLED = 'true';
  geminiService.resetGeminiRuntimeStateForTest();
  chatService.resetRateLimitsForTest();
  chatBotService.resetBotStateForTest();
  await simulatorService.resetMatch('demo');
  await db.query('DELETE FROM chat_messages');
  await db.query('DELETE FROM fan_questions');
});

describe('Issue 1 — Cricket FAQ Fallback on Gemini HTTP 429 & Honest Statuses', () => {
  it('answers cricket FAQ and typo-tolerant questions honestly with fallback source when Gemini returns 429', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      json: async () => ({}),
    }));

    const ask = (question) =>
      request(app)
        .post('/api/matches/demo/ask')
        .set('Authorization', `Bearer ${satya.token}`)
        .send({ question });

    const q1 = await ask('What is cricket?');
    expect(q1.status).toBe(200);
    expect(q1.body.status).toBe('fallback');
    expect(q1.body.source).toBe('cricket_faq_fallback');
    expect(q1.body.answer).toMatch(/bat-and-ball/i);

    const qLbw = await ask('wot is lwb?');
    expect(qLbw.body.source).toBe('cricket_faq_fallback');
    expect(qLbw.body.answer).toMatch(/Leg Before Wicket/i);

    const qSix = await ask('wat is a sixx?');
    expect(qSix.body.source).toBe('cricket_faq_fallback');
    expect(qSix.body.answer).toMatch(/6 runs/i);

    const qCap = await ask('Who is the captn of India?');
    expect(qCap.body.source).toBe('cricket_faq_fallback');
    expect(qCap.body.answer).toMatch(/Test, ODI, or T20I/i);
    expect(qCap.body.answer).toMatch(/not stored in our match database/i);

    const qNonCricket = await ask('Explain quantum entanglement.');
    expect(qNonCricket.body.status).toBe('unavailable');
    expect(qNonCricket.body.source).toBe('gemini_unavailable');
    expect(qNonCricket.body.answer).toMatch(/temporarily unavailable/i);
  });

  it('answers all 7 required FAQ questions under HTTP 429 without calling Gemini again during cooldown', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      json: async () => ({}),
    }));
    global.fetch = fetchMock;

    const ask = (question) =>
      request(app)
        .post('/api/matches/demo/ask')
        .set('Authorization', `Bearer ${satya.token}`)
        .send({ question });

    const cases = [
      { q: 'What is cricket?', match: /bat-and-ball/i },
      { q: 'What is LBW?', match: /Leg Before Wicket/i },
      { q: 'What is a hat-trick?', match: /3 wickets off 3 consecutive/i },
      {
        q: 'Who is the Indian team captain?',
        match: /Test, ODI, or T20I/i,
        notMatch: /\b(Rohit Sharma|Virat Kohli|Shubman Gill|Suryakumar Yadav|Jasprit Bumrah|Hardik Pandya)\b/i,
      },
      { q: 'What is a no-ball?', match: /illegal delivery/i },
      { q: 'What is the difference between Test and ODI cricket?', match: /5 days.*50 overs/i },
      { q: 'What is a powerplay?', match: /fielding restrictions/i },
    ];

    // Q1 triggers HTTP 429 and puts Gemini into cooldown
    const first = await ask(cases[0].q);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('fallback');
    expect(first.body.source).toBe('cricket_faq_fallback');
    expect(first.body.answer).toMatch(cases[0].match);
    expect(first.body.answer).not.toMatch(/Gemini Unavailable|rate limit reached/i);

    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThanOrEqual(1);
    expect(geminiService.getGeminiRuntimeStats().commentaryCooldownActive).toBe(true);

    // Q2-Q7 must all be answered from verified cricket_faq_fallback with ZERO extra Gemini calls
    for (const item of cases.slice(1)) {
      const res = await ask(item.q);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('fallback');
      expect(res.body.source).toBe('cricket_faq_fallback');
      expect(res.body.answer).toMatch(item.match);
      expect(res.body.answer).not.toMatch(/Gemini Unavailable|rate limit reached/i);
      if (item.notMatch) {
        expect(res.body.answer).not.toMatch(item.notMatch);
      }
    }

    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it('explains subjectivity and separates general knowledge from live demo match stats for best player', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      json: async () => ({}),
    }));

    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 4 });

    const res = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${satya.token}`)
      .send({ question: 'Who is the best player?' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('fallback');
    expect(res.body.source).toBe('db_grounded_fallback');
    expect(res.body.answer).toMatch(/subjective/i);
    expect(res.body.answer).toMatch(/Don Bradman|Sachin Tendulkar/i);
    expect(res.body.answer).toMatch(/Live demo match stats \(separate from general opinion\):/i);
    expect(res.body.answer).toContain('4 runs');
  });

  it('uses verified DB stats for current match questions during Gemini 429', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      json: async () => ({}),
    }));

    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 6 });

    const res = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${satya.token}`)
      .send({ question: 'Who scored the most runs?' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('fallback');
    expect(res.body.source).toBe('db_grounded_fallback');
    expect(res.body.answer).toContain('6 runs');
  });
});

describe('Issue 2 — Live Fan Chat Assistant, Greetings, Live DB, Typo Handling & Dedupe', () => {
  it('replies naturally to greetings, live DB queries, and cricket FAQ questions over WS without duplicates', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      json: async () => ({}),
    }));

    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 4 });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 6 });

    const wsSatya = await connectWs(satya.token);
    const wsPriya = await connectWs(priya.token);
    await new Promise((r) => setTimeout(r, 200));

    // Greeting 1 & 2
    const rHi = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${satya.token}`)
      .send({ message: 'hi' });
    expect(rHi.status).toBe(201);

    await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${priya.token}`)
      .send({ message: 'What is the current score?' });

    await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${satya.token}`)
      .send({ message: 'Who is the captn of India?' });

    await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${priya.token}`)
      .send({ message: 'What is LBW?' });

    await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${satya.token}`)
      .send({ message: 'Who is your fav player?' });

    // Wait for async non-blocking bot replies to commit & broadcast
    await new Promise((r) => setTimeout(r, 500));

    // Attempt duplicate bot reply directly -> MUST NOT insert a duplicate!
    const dupAttempt = await chatBotService.maybeReplyToFanMessage({
      matchId: 'demo',
      fanMessageRow: rHi.body.message,
    });
    expect(dupAttempt).toBeNull();

    // Verify DB history contains fan messages AND exactly 5 unique bot replies
    const histRes = await request(app).get('/api/matches/demo/chat?limit=50');
    expect(histRes.status).toBe(200);
    const botMsgs = histRes.body.messages.filter((m) => m.senderType === 'bot');
    expect(botMsgs).toHaveLength(5);
    expect(new Set(botMsgs.map((b) => b.replyToId)).size).toBe(5);
    expect(botMsgs.every((b) => /Aarav/i.test(b.userName))).toBe(true);

    // Check actual grounded live score reply
    expect(botMsgs.some((b) => b.answerSource === 'db_grounded' && b.message.includes('10/0'))).toBe(
      true
    );
    expect(botMsgs.some((b) => b.message.includes('Leg Before Wicket'))).toBe(true);
    expect(botMsgs.some((b) => b.answerSource === 'greeting')).toBe(true);

    // Both Satya and Priya received bot replies live over WS
    expect(wsSatya.chats.filter((c) => c.senderType === 'bot').length).toBe(5);
    expect(wsPriya.chats.filter((c) => c.senderType === 'bot').length).toBe(5);

    wsSatya.ws.close();
    wsPriya.ws.close();
  });

  it('does NOT trigger bot reply for blocked abusive messages (HTTP 422)', async () => {
    const blocked = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${satya.token}`)
      .send({ message: 'You idiot moron' });
    expect(blocked.status).toBe(422);

    await new Promise((r) => setTimeout(r, 200));
    const histRes = await request(app).get('/api/matches/demo/chat');
    expect(histRes.body.messages).toHaveLength(0);
  });
});
