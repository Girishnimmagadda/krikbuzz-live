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

const FAN_NAMES = [
  'Rohan Deshmukh',
  'Ananya Iyer',
  'Karthik Nair',
  'Meera Kulkarni',
  'Vikram Reddy',
  'Sneha Menon',
  'Arjun Verma',
  'Pooja Joshi',
  'Nikhil Rao',
  'Divya Pillai',
];

let app;
let server;
let wsManager;
let wsUrl;
let fans = [];
const originalFetch = global.fetch;

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}/ws?matchId=demo&since=0&token=${encodeURIComponent(token)}`);
    const chats = [];
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'chat' && m.message) chats.push(m.message);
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

  fans = [];
  for (let i = 0; i < FAN_NAMES.length; i++) {
    const res = await request(app).post('/api/auth/signup').send({
      name: FAN_NAMES[i],
      email: `compfan${i}@example.com`,
      password: 'Password123!',
    });
    expect(res.status).toBe(201);
    fans.push({ token: res.body.token, user: res.body.user });
  }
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
  process.env.GEMINI_API_KEY = 'fake-audit-key-never-leak';
  process.env.AI_BACKOFF_BASE_MS = '10';
  process.env.AI_COOLDOWN_ON_429_MS = '30000';
  process.env.CHAT_BOT_ENABLED = 'true';
  geminiService.resetGeminiRuntimeStateForTest();
  chatService.resetRateLimitsForTest();
  chatBotService.resetBotStateForTest();
  await simulatorService.resetMatch('demo');
  await db.query('DELETE FROM chat_messages');
  await db.query('DELETE FROM fan_questions');
});

describe('Competition Audit — All 14 Ask the Match Questions (HTTP 429 & Invalid Key)', () => {
  it('answers all 14 audit questions accurately with zero repeated Gemini calls during HTTP 429 cooldown', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      json: async () => ({}),
    }));
    global.fetch = fetchMock;

    // Seed verified live match state (6 legal deliveries + 1 wicket + 1 six + 1 four = 11/1 in 1.0 ov)
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 4 });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 6 });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 1 });
    await simulatorService.simulateOneBall('demo', { eventType: 'wicket', wicketType: 'Bowled' });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 0 });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 0 });

    const ask = (question) =>
      request(app)
        .post('/api/matches/demo/ask')
        .set('Authorization', `Bearer ${fans[0].token}`)
        .send({ question });

    // Q1 triggers HTTP 429 & activates cooldown
    const q1 = await ask('What is cricket?');
    expect(q1.status).toBe(200);
    expect(q1.body.source).toBe('cricket_faq_fallback');
    expect(q1.body.answer).toMatch(/bat-and-ball/i);

    const callsAfterQ1 = fetchMock.mock.calls.length;
    expect(callsAfterQ1).toBeGreaterThanOrEqual(1);
    expect(geminiService.getGeminiRuntimeStats().commentaryCooldownActive).toBe(true);

    // Remaining 13 questions — MUST trigger 0 extra Gemini calls during cooldown!
    const checks = [
      { q: 'What is LBW?', source: 'cricket_faq_fallback', match: /Leg Before Wicket/i },
      { q: 'What is a hat-trick?', source: 'cricket_faq_fallback', match: /3 wickets off 3 consecutive/i },
      { q: 'What is a no-ball?', source: 'cricket_faq_fallback', match: /illegal delivery/i },
      {
        q: 'What is the difference between Test and ODI cricket?',
        source: 'cricket_faq_fallback',
        match: /5 days.*50 overs/i,
      },
      {
        q: 'Who is the Indian team captain?',
        source: 'cricket_faq_fallback',
        match: /Test, ODI, or T20I/i,
      },
      {
        q: 'Who is the best player in cricket?',
        source: 'db_grounded_fallback',
        match: /subjective/i,
      },
      {
        q: 'Who is the current top scorer in this match?',
        source: 'db_grounded_fallback',
        match: /runs/i,
      },
      {
        q: 'What is the current run rate?',
        source: 'db_grounded_fallback',
        match: /Current run rate \(CRR\).*11\.00/i,
      },
      {
        q: 'How many wickets have fallen?',
        source: 'db_grounded_fallback',
        match: /lost 1 wicket/i,
      },
      {
        q: 'What happened in the last over?',
        source: 'db_grounded_fallback',
        match: /11 runs, 1 wicket/i,
      },
      {
        q: 'How many sixes might be hit in the next over?',
        source: 'db_grounded_prediction_fallback',
        match: /Prediction/i,
        isPrediction: true,
      },
      { q: 'Explain cricket powerplay.', source: 'cricket_faq_fallback', match: /fielding restrictions/i },
      {
        q: 'What is the weather in Bengaluru?',
        source: 'grounded_refusal',
        refused: true,
        match: /cannot verify/i,
      },
    ];

    for (const c of checks) {
      const res = await ask(c.q);
      expect(res.status).toBe(200);
      expect(res.body.source).toBe(c.source);
      expect(res.body.answer).toMatch(c.match);
      if (c.isPrediction) expect(res.body.isPrediction).toBe(true);
      if (c.refused) expect(res.body.refused).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain('fake-audit-key-never-leak');
    }

    expect(fetchMock.mock.calls.length).toBe(callsAfterQ1);
  });

  it('degrades gracefully on invalid API key (HTTP 401) without exposing secrets', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 401,
      headers: { get: () => null },
      json: async () => ({ error: { message: 'API key invalid' } }),
    }));

    const res = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fans[0].token}`)
      .send({ question: 'Explain dark matter physics.' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('unavailable');
    expect(res.body.source).toBe('gemini_unavailable');
    expect(JSON.stringify(res.body)).not.toContain('fake-audit-key-never-leak');
  });
});

describe('Competition Audit — 10-Client Fan Chat, All 10 Messages & Moderation Under Cooldown', () => {
  it('delivers all 10 audit chat messages and unique bot replies to 10 simultaneous WS clients', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      json: async () => ({}),
    }));
    global.fetch = fetchMock;

    // Seed verified live score & wicket so chat bot reports accurate DB data
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 4 });
    await simulatorService.simulateOneBall('demo', { eventType: 'wicket', wicketType: 'Caught' });

    const clients = await Promise.all(fans.map((f) => connectWs(f.token)));
    await new Promise((r) => setTimeout(r, 250));

    const testMessages = [
      'Hello everyone!',
      'Who is the captain of India?',
      'Who is your favourite cricket player?',
      'What is the current score?',
      'Who is batting now?',
      'India will win today!', // Cheer — must NOT trigger bot reply
      'Who is your biggest fan?',
      'What is a six?',
      'Tell me about Virat Kohli.',
      'Who is the best bowler?',
    ];

    for (let i = 0; i < testMessages.length; i++) {
      const res = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fans[i].token}`)
        .send({ message: testMessages[i] });
      expect(res.status).toBe(201);
      expect(res.body.message.userName).toBe(FAN_NAMES[i]);
      expect(Number.isNaN(new Date(res.body.message.createdAt).getTime())).toBe(false);
    }

    // Wait for async bot replies to commit and broadcast to all 10 clients
    await new Promise((r) => setTimeout(r, 700));

    // Verify DB messages: 10 fan messages + 9 unique bot replies (cheer skipped!)
    const histRes = await request(app).get('/api/matches/demo/chat?limit=50');
    expect(histRes.status).toBe(200);
    const allMsgs = histRes.body.messages;
    const fanMsgs = allMsgs.filter((m) => m.senderType === 'fan');
    const botMsgs = allMsgs.filter((m) => m.senderType === 'bot');

    expect(fanMsgs).toHaveLength(10);
    expect(botMsgs).toHaveLength(9);
    expect(new Set(botMsgs.map((b) => b.replyToId)).size).toBe(9);
    expect(botMsgs.every((b) => b.answerSource !== 'gemini_unavailable')).toBe(true);

    // Check specific accurate bot responses
    expect(botMsgs.some((b) => /Test, ODI, or T20I/i.test(b.message))).toBe(true);
    expect(botMsgs.some((b) => b.answerSource === 'db_grounded' && b.message.includes('4/1'))).toBe(true);
    expect(botMsgs.some((b) => b.answerSource === 'db_grounded' && /Currently at the crease/i.test(b.message))).toBe(true);
    expect(botMsgs.some((b) => /Virat Kohli is an iconic/i.test(b.message))).toBe(true);
    expect(botMsgs.some((b) => /Best bowler is subjective/i.test(b.message))).toBe(true);
    expect(botMsgs.some((b) => /6 runs/i.test(b.message))).toBe(true);
    expect(botMsgs.some((b) => /real winner here/i.test(b.message))).toBe(true);

    // Every single one of the 10 connected WS clients received all 19 messages with ZERO duplicates!
    for (const c of clients) {
      expect(c.chats).toHaveLength(19);
      expect(new Set(c.chats.map((m) => m.id)).size).toBe(19);
      c.ws.close();
    }

    // Verify abusive message is STILL blocked with HTTP 422 even when Gemini is in 429 cooldown
    const blocked = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fans[0].token}`)
      .send({ message: 'You idiot moron' });
    expect(blocked.status).toBe(422);
  });
});
