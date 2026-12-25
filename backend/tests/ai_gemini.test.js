const http = require('http');
const request = require('supertest');
const WebSocket = require('ws');
const createApp = require('../src/app');
const { resetAndSeed, teardown, db } = require('./setup');
const { attachWebSocketServer } = require('../src/ws/wsServer');
const simulatorService = require('../src/services/simulator.service');
const chatService = require('../src/services/chat.service');

let app;
let server;
let wsManager;
let wsUrl;
let adminToken;
let fanToken;
const originalFetch = global.fetch;

function mockGeminiJson(responder) {
  global.fetch = jest.fn(async (url, opts) => {
    const body = JSON.parse(opts.body);
    const prompt = body.contents[0].parts[0].text;
    const output = await responder(prompt, url);
    if (output instanceof Error) throw output;
    if (output && output.__httpError) {
      return { ok: false, status: output.__httpError, json: async () => ({}) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }],
      }),
    };
  });
}

function connectWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}/ws?matchId=demo&since=0&token=${encodeURIComponent(token)}`);
    const events = [];
    ws.on('message', (data) => events.push(JSON.parse(data.toString())));
    ws.once('open', () => resolve({ ws, events }));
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

  const adminLogin = await request(app).post('/api/auth/login').send({
    email: 'admin@test.krikbuzz.live',
    password: 'AdminPassword123!',
  });
  adminToken = adminLogin.body.token;

  const fanSignup = await request(app).post('/api/auth/signup').send({
    name: 'AI Test Fan',
    email: 'aifan@example.com',
    password: 'Password123!',
  });
  fanToken = fanSignup.body.token;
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
  delete process.env.GEMINI_API_KEY;
  chatService.resetRateLimitsForTest();
  await simulatorService.resetMatch('demo');
});

describe('Gemini AI Integration (M6)', () => {
  it('generates async post-commit commentary and broadcasts type=commentary AFTER type=ball', async () => {
    process.env.GEMINI_API_KEY = 'fake-test-gemini-key';
    mockGeminiJson(async (prompt) => {
      await new Promise((r) => setTimeout(r, 80));
      expect(prompt).toContain('Ball data:');
      return { commentary: 'Crisp strike for four! The score moves forward.' };
    });

    const client = await connectWs(fanToken);
    await new Promise((r) => setTimeout(r, 200));

    const simRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', event: { eventType: 'run', runsOffBat: 4 } });

    expect(simRes.status).toBe(201);
    const ballId = simRes.body.ball.id;

    // Wait for async post-commit commentary hook to complete
    await new Promise((r) => setTimeout(r, 350));

    const ballIdx = client.events.findIndex((e) => e.type === 'ball' && e.seq === 1);
    const commIdx = client.events.findIndex((e) => e.type === 'commentary' && e.ballId === ballId);

    expect(ballIdx).toBeGreaterThanOrEqual(0);
    expect(commIdx).toBeGreaterThan(ballIdx);
    expect(client.events[commIdx].aiCommentary).toBe(
      'Crisp strike for four! The score moves forward.'
    );

    const dbRow = await db.query('SELECT ai_commentary, ai_status FROM balls WHERE id = $1', [ballId]);
    expect(dbRow.rows[0]).toEqual({
      ai_commentary: 'Crisp strike for four! The score moves forward.',
      ai_status: 'generated',
    });

    client.ws.close();
  });

  it('keeps scoreboard and ball broadcast working when Gemini API fails', async () => {
    process.env.GEMINI_API_KEY = 'fake-test-gemini-key';
    mockGeminiJson(async () => ({ __httpError: 503 }));

    const simRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', event: { eventType: 'run', runsOffBat: 6 } });

    expect(simRes.status).toBe(201);
    expect(simRes.body.match.currentInnings.runs).toBe(6);

    // Wait long enough for the 1-time 400ms retry on HTTP 503 to finish cleanly
    await new Promise((r) => setTimeout(r, 750));
    const dbRow = await db.query('SELECT ai_status FROM balls WHERE id = $1', [simRes.body.ball.id]);
    expect(dbRow.rows[0].ai_status).toBe('unavailable');
  });

  it('answers Ask the Match with verified DB stats via Gemini and refuses unsupported questions without calling Gemini', async () => {
    // Seed exact match state: 1 wide + 1 four = 5 runs
    await simulatorService.simulateOneBall('demo', { eventType: 'wide', extraRuns: 1 });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 4 });

    process.env.GEMINI_API_KEY = 'fake-test-gemini-key';
    mockGeminiJson(async (prompt) => {
      // Ensure verified DB JSON was passed to Gemini
      expect(prompt).toContain('"extras":1');
      expect(prompt).toContain('"runs":5');
      return {
        answer: 'India is 5/0 in 0.1 overs with 1 wide extra and 1 four.',
        refused: false,
        citedStats: ['Score: 5/0', 'Extras: 1'],
      };
    });

    const unauth = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is the score?' });
    expect(unauth.status).toBe(401);

    const okRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ question: 'What is the current score and extras?' });

    expect(okRes.status).toBe(200);
    expect(okRes.body.refused).toBe(false);
    expect(okRes.body.source).toBe('gemini_grounded');
    expect(okRes.body.answer).toContain('5/0');

    // Now test unsupported questions -> refused WITHOUT calling Gemini!
    global.fetch.mockClear();
    const weatherRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ question: 'What is the weather in Bengaluru right now?' });

    expect(weatherRes.status).toBe(200);
    expect(weatherRes.body.refused).toBe(true);
    expect(weatherRes.body.source).toBe('grounded_refusal');
    expect(global.fetch).not.toHaveBeenCalled();

    const tossRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ question: 'Who won the toss?' });
    expect(tossRes.body.refused).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('falls back to deterministic DB-grounded answers and honest refusal when Gemini is unconfigured', async () => {
    delete process.env.GEMINI_API_KEY;
    await simulatorService.simulateOneBall('demo', { eventType: 'wide', extraRuns: 1 });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 6 });

    const extrasRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ question: 'How many wides and extras?' });

    expect(extrasRes.status).toBe(200);
    expect(extrasRes.body.refused).toBe(false);
    expect(extrasRes.body.source).toBe('db_grounded_fallback');
    expect(extrasRes.body.answer).toContain('1 wides');

    const unknownRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ question: 'Tell me something random about penguins' });

    expect(unknownRes.status).toBe(200);
    expect(unknownRes.body.questionType).toBe('general');
    expect(unknownRes.body.status).toBe('unavailable');
    expect(unknownRes.body.source).toBe('gemini_unavailable');
  });

  it('uses Gemini AI moderation for nuanced abuse and blocks with HTTP 422', async () => {
    process.env.GEMINI_API_KEY = 'fake-test-gemini-key';
    mockGeminiJson(async (prompt) => {
      if (prompt.includes('ruined society')) {
        return { blocked: true, reason: 'Nuanced harassment flagged by Gemini AI.' };
      }
      return { blocked: false, reason: '' };
    });

    const blocked = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ message: 'People like you ruined society forever' });

    expect(blocked.status).toBe(422);
    expect(blocked.body.details.source).toBe('gemini_ai');

    const allowed = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ message: 'Awesome bowling spell under pressure!' });

    expect(allowed.status).toBe(201);
  });
});
