const http = require('http');
const request = require('supertest');
const WebSocket = require('ws');
const createApp = require('../src/app');
const { resetAndSeed, teardown } = require('./setup');
const { attachWebSocketServer } = require('../src/ws/wsServer');
const simulatorService = require('../src/services/simulator.service');
const chatService = require('../src/services/chat.service');

let app;
let server;
let wsManager;
let wsUrl;
let adminToken;
let fanA;
let fanB;
let fanC;
let fanD;

async function signupFan(name, email) {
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
    let ready = false;
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'chat') chats.push(msg.message);
      if (msg.type === 'replay_complete') ready = true;
    });
    ws.once('open', () => resolve({ ws, chats, isReady: () => ready }));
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

  fanA = await signupFan('Alpha Fan', 'alpha@example.com');
  fanB = await signupFan('Beta Fan', 'beta@example.com');
  fanC = await signupFan('Gamma Fan', 'gamma@example.com');
  fanD = await signupFan('Delta Fan', 'delta@example.com');
});

afterAll(async () => {
  await simulatorService.stopAllSimulators();
  wsManager.close();
  await new Promise((resolve) => server.close(resolve));
  await teardown();
});

beforeEach(async () => {
  chatService.resetRateLimitsForTest();
  await simulatorService.resetMatch('demo');
});

describe('Predictions & Live Leaderboard (M4 — 3 buckets: 0-5, 6-10, 11+)', () => {
  it('rejects invalid buckets and enforces auth', async () => {
    const unauth = await request(app).post('/api/matches/demo/predictions').send({
      inningsNo: 1,
      overNo: 1,
      bucket: '0-5',
    });
    expect(unauth.status).toBe(401);

    const invalid = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ inningsNo: 1, overNo: 1, bucket: '9-12' });
    expect(invalid.status).toBe(400);
  });

  it('prevents duplicates, locks on first ball (even wide), and auto-scores exact (10), adjacent (3), and far (0)', async () => {
    // Multi-account predictions before Over 1 starts
    const pA = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ inningsNo: 1, overNo: 1, bucket: '0-5' });
    expect(pA.status).toBe(201);

    const pB = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ inningsNo: 1, overNo: 1, bucket: '6-10' });
    expect(pB.status).toBe(201);

    const pC = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanC.token}`)
      .send({ inningsNo: 1, overNo: 1, bucket: '11+' });
    expect(pC.status).toBe(201);

    // Duplicate prediction by Fan A rejected with 409
    const dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ inningsNo: 1, overNo: 1, bucket: '6-10' });
    expect(dup.status).toBe(409);

    // Submit Over 2 predictions BEFORE Over 2 starts (Fan A: 0-5, Fan C: 11+)
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ inningsNo: 1, overNo: 2, bucket: '0-5' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanC.token}`)
      .send({ inningsNo: 1, overNo: 2, bucket: '11+' });

    // Bowl a WIDE (illegal ball) to start Over 1!
    await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', event: { eventType: 'wide', extraRuns: 1 } });

    // Fan D tries to predict Over 1 AFTER wide started it -> MUST be locked (409)!
    const late = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanD.token}`)
      .send({ inningsNo: 1, overNo: 1, bucket: '6-10' });
    expect(late.status).toBe(409);

    // Complete Over 1 with 6 more runs -> total 7 runs (bucket '6-10')
    const over1Events = [
      { eventType: 'run', runsOffBat: 2 },
      { eventType: 'run', runsOffBat: 1 },
      { eventType: 'run', runsOffBat: 0 },
      { eventType: 'run', runsOffBat: 2 },
      { eventType: 'run', runsOffBat: 1 },
      { eventType: 'run', runsOffBat: 0 },
    ];
    for (const ev of over1Events) {
      await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'step', event: ev });
    }

    // Check leaderboard after Over 1: Fan B (10 exact), Fan A (3 adj), Fan C (3 adj)
    let lbRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard[0]).toMatchObject({
      name: 'Beta Fan',
      totalPoints: 10,
      exactHits: 1,
    });

    // Complete Over 2 with 14 runs -> bucket '11+' (Fan A '0-5' gets 0 pts, Fan C '11+' gets 10 pts)
    const over2Events = [
      { eventType: 'run', runsOffBat: 6 },
      { eventType: 'run', runsOffBat: 4 },
      { eventType: 'run', runsOffBat: 1 },
      { eventType: 'run', runsOffBat: 2 },
      { eventType: 'run', runsOffBat: 1 },
      { eventType: 'run', runsOffBat: 0 },
    ];
    for (const ev of over2Events) {
      await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'step', event: ev });
    }

    lbRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbRes.body.leaderboard[0]).toMatchObject({
      name: 'Gamma Fan',
      totalPoints: 13,
      exactHits: 1,
      adjacentHits: 1,
    });
    expect(lbRes.body.leaderboard[1]).toMatchObject({
      name: 'Beta Fan',
      totalPoints: 10,
      exactHits: 1,
    });
    expect(lbRes.body.leaderboard[2]).toMatchObject({
      name: 'Alpha Fan',
      totalPoints: 3,
      exactHits: 0,
      adjacentHits: 1,
    });
  });
});

describe('Real-Time Fan Chat, Rate Limiting & Moderation (M5)', () => {
  it('broadcasts approved chat messages over WS and blocks abusive messages with HTTP 422', async () => {
    const cA = await connectWs(fanA.token);
    const cB = await connectWs(fanB.token);
    await new Promise((r) => setTimeout(r, 300));

    // Fan A sends friendly cricket message
    const okRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ message: 'What a cover drive by Kohli!' });
    expect(okRes.status).toBe(201);

    // Fan B sends abusive message -> MUST be blocked with HTTP 422
    const blockedRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ message: 'You are such an idiot asshole' });
    expect(blockedRes.status).toBe(422);

    await new Promise((r) => setTimeout(r, 300));

    // Both clients received ONLY the approved message
    expect(cA.chats.map((m) => m.message)).toEqual(['What a cover drive by Kohli!']);
    expect(cB.chats.map((m) => m.message)).toEqual(['What a cover drive by Kohli!']);

    // History endpoint also excludes blocked message
    const hist = await request(app).get('/api/matches/demo/chat');
    expect(hist.status).toBe(200);
    expect(hist.body.messages.length).toBe(1);
    expect(hist.body.messages[0].message).toBe('What a cover drive by Kohli!');

    cA.ws.close();
    cB.ws.close();
  });

  it('enforces exact 5 messages per user per 10 seconds rate limit (HTTP 429)', async () => {
    // Fan A sends 5 messages -> all succeed (201)
    for (let i = 1; i <= 5; i++) {
      const r = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanA.token}`)
        .send({ message: `Go India #${i}` });
      expect(r.status).toBe(201);
    }

    // Fan A's 6th message within 10s -> rejected (429)
    const sixth = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ message: 'Spam message #6' });
    expect(sixth.status).toBe(429);

    // Fan B (different user) is NOT affected -> succeeds (201)
    const otherUser = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ message: 'Nice bowling Cummins!' });
    expect(otherUser.status).toBe(201);
  });
});
