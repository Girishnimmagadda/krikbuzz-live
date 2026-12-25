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
let fanToken;

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function connectClient(token, since = 0) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}/ws?matchId=demo&since=${since}&token=${encodeURIComponent(token)}`);
    const seqs = [];
    const receivedAtBySeq = new Map();
    let replayDone = false;

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'ball') {
        seqs.push(msg.seq);
        receivedAtBySeq.set(msg.seq, Date.now());
      }
      if (msg.type === 'replay_complete') {
        replayDone = true;
      }
    });

    const timer = setTimeout(() => reject(new Error('WS connect timeout')), 10000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve({ ws, seqs, receivedAtBySeq, isReplayDone: () => replayDone });
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function waitUntil(predicate, timeoutMs = 10000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

beforeAll(async () => {
  await resetAndSeed();
  app = createApp();
  server = http.createServer(app);
  wsManager = attachWebSocketServer(server);
  await new Promise((resolve) => server.listen(0, resolve));
  wsUrl = `ws://127.0.0.1:${server.address().port}`;

  const adminRes = await request(app).post('/api/auth/login').send({
    email: 'admin@test.krikbuzz.live',
    password: 'AdminPassword123!',
  });
  adminToken = adminRes.body.token;

  const fanRes = await request(app).post('/api/auth/signup').send({
    name: 'Load Fan',
    email: 'loadfan@example.com',
    password: 'Password123!',
  });
  fanToken = fanRes.body.token;
});

afterAll(async () => {
  await simulatorService.stopAllSimulators();
  wsManager.close();
  await new Promise((resolve) => server.close(resolve));
  await teardown();
});

beforeEach(async () => {
  chatService.resetRateLimitsForTest();
  await simulatorService.stopAllSimulators();
  await simulatorService.resetMatch('demo');
});

describe('Phase 5 — 50 Concurrent WebSocket Clients & Full Contract Verification', () => {
  it('delivers ordered, complete, duplicate-free balls to 50 concurrent WS clients and measures latency', async () => {
    const CLIENT_COUNT = 50;
    const TOTAL_BALLS = 8;

    // Seed 2 balls prior to connection to test mixed replay + live across 50 clients
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 1 });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 4 });

    const clients = await Promise.all(
      Array.from({ length: CLIENT_COUNT }, (_, i) =>
        connectClient(i % 2 === 0 ? fanToken : adminToken, i < 10 ? 1 : 0)
      )
    );

    await waitUntil(
      () => clients.every((c) => c.isReplayDone()),
      15000,
      'all 50 clients replay_complete'
    );
    expect(wsManager.getConnectedCount('demo')).toBe(CLIENT_COUNT);

    // Measure live fan-out latency for balls 3..8 across all 50 clients
    const latenciesMs = [];
    for (let seq = 3; seq <= TOTAL_BALLS; seq++) {
      const sentAt = Date.now();
      await simulatorService.simulateOneBall('demo', {
        eventType: seq % 4 === 0 ? 'wide' : 'run',
        runsOffBat: seq % 4 === 0 ? 0 : seq % 6,
        extraRuns: seq % 4 === 0 ? 1 : 0,
      });

      await waitUntil(
        () => clients.every((c) => c.receivedAtBySeq.has(seq)),
        10000,
        `all 50 clients receive seq ${seq}`
      );

      for (const c of clients) {
        latenciesMs.push(c.receivedAtBySeq.get(seq) - sentAt);
      }
    }

    // Verify sequence completeness, ascending order, and zero duplicates for EVERY client
    for (let i = 0; i < CLIENT_COUNT; i++) {
      const expected = i < 10 ? [2, 3, 4, 5, 6, 7, 8] : [1, 2, 3, 4, 5, 6, 7, 8];
      expect(clients[i].seqs).toEqual(expected);
      expect(new Set(clients[i].seqs).size).toBe(expected.length);
    }

    latenciesMs.sort((a, b) => a - b);
    const stats = {
      clients: CLIENT_COUNT,
      deliveriesMeasured: latenciesMs.length,
      minMs: latenciesMs[0],
      p50Ms: percentile(latenciesMs, 50),
      p95Ms: percentile(latenciesMs, 95),
      maxMs: latenciesMs[latenciesMs.length - 1],
    };

    // Emit metrics clearly into Jest output for reporting
    console.log('WS_50_CLIENT_LATENCY_STATS=' + JSON.stringify(stats));
    expect(stats.p95Ms).toBeLessThan(2000);

    for (const c of clients) c.ws.close();
  });

  it('verifies continuous simulator auto-ticks without manual intervention', async () => {
    const start = await simulatorService.startSimulator('demo', 350);
    expect(start.running).toBe(true);

    await waitUntil(
      () => true,
      100,
      'noop'
    );
    await new Promise((r) => setTimeout(r, 1200));
    await simulatorService.stopSimulator('demo');

    const ballsRes = await request(app).get('/api/matches/demo/balls?since=0');
    expect(ballsRes.status).toBe(200);
    expect(ballsRes.body.count).toBeGreaterThanOrEqual(2);
    const seqs = ballsRes.body.balls.map((b) => b.seq);
    expect(seqs.every((v, i) => i === 0 || v === seqs[i - 1] + 1)).toBe(true);
  });

  it('smoke-checks all 11 mandatory API contract endpoints in one pass', async () => {
    // 1. GET /api/health
    const h = await request(app).get('/api/health');
    expect(h.status).toBe(200);
    expect(h.body).toEqual({ status: 'ok' });

    // 2. POST /api/auth/signup
    const su = await request(app).post('/api/auth/signup').send({
      name: 'Contract Fan',
      email: 'contract@example.com',
      password: 'Password123!',
      role: 'admin',
    });
    expect(su.status).toBe(201);
    expect(su.body.user.role).toBe('fan');
    expect(su.body.token).toBeTruthy();

    // 3. POST /api/auth/login
    const li = await request(app).post('/api/auth/login').send({
      email: 'contract@example.com',
      password: 'Password123!',
    });
    expect(li.status).toBe(200);
    expect(li.body.token).toBeTruthy();
    const token = li.body.token;

    // 4. GET /api/matches
    const m = await request(app).get('/api/matches');
    expect(m.status).toBe(200);
    expect(m.body.matches.some((x) => x.id === 'demo')).toBe(true);

    // 5. POST /api/matches/:id/predictions
    const pr = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ inningsNo: 1, overNo: 1, bucket: '6-10' });
    expect(pr.status).toBe(201);

    // 6. POST /api/matches/:id/simulate (fan blocked, admin allowed)
    const simFan = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'step' });
    expect(simFan.status).toBe(403);

    const simAdmin = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', event: { eventType: 'run', runsOffBat: 4 } });
    expect(simAdmin.status).toBe(201);

    // 7. GET /api/matches/:id/balls?since=:seq
    const b = await request(app).get('/api/matches/demo/balls?since=0');
    expect(b.status).toBe(200);
    expect(b.body.balls.map((x) => x.seq)).toEqual([1]);

    // 8. GET /api/matches/:id/leaderboard
    const lb = await request(app).get('/api/matches/demo/leaderboard');
    expect(lb.status).toBe(200);
    expect(Array.isArray(lb.body.leaderboard)).toBe(true);

    // 9. POST /api/matches/:id/chat
    const ch = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ message: 'Great start!' });
    expect(ch.status).toBe(201);

    // 10. POST /api/matches/:id/ask (grounded + refusal)
    const askOk = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'What is the current score?' });
    expect(askOk.status).toBe(200);
    expect(askOk.body.refused).toBe(false);
    expect(askOk.body.answer).toContain('4/0');

    const askRefuse = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'What is the ticket price and crowd size?' });
    expect(askRefuse.status).toBe(200);
    expect(askRefuse.body.refused).toBe(true);
  });
});
