const http = require('http');
const request = require('supertest');
const WebSocket = require('ws');
const createApp = require('../src/app');
const { resetAndSeed, teardown } = require('./setup');
const { attachWebSocketServer } = require('../src/ws/wsServer');
const simulatorService = require('../src/services/simulator.service');

let app;
let server;
let wsManager;
let baseUrl;
let wsUrl;
let adminToken;
let fanToken;

function connectWs({ matchId = 'demo', since = 0, token }) {
  return new Promise((resolve, reject) => {
    const query = new URLSearchParams({ matchId, since: String(since) });
    if (token) query.set('token', token);
    const ws = new WebSocket(`${wsUrl}/ws?${query.toString()}`);
    const messages = [];
    const ballSeqs = [];

    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      messages.push(msg);
      if (msg.type === 'ball') {
        ballSeqs.push(msg.seq);
      }
    });

    ws.once('open', () => resolve({ ws, messages, ballSeqs }));
    ws.once('error', (err) => reject(err));
  });
}

function waitForReplayComplete(client, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const found = client.messages.find((m) => m.type === 'replay_complete');
    if (found) return resolve(found);

    const timer = setTimeout(() => reject(new Error('Timed out waiting for replay_complete')), timeoutMs);
    const onMsg = (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'replay_complete') {
        clearTimeout(timer);
        client.ws.off('message', onMsg);
        resolve(msg);
      }
    };
    client.ws.on('message', onMsg);
  });
}

function waitForBallSeq(client, targetSeq, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    if (client.ballSeqs.includes(targetSeq)) return resolve();
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ball seq ${targetSeq}; got [${client.ballSeqs.join(',')}]`)),
      timeoutMs
    );
    const onMsg = (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'ball' && msg.seq === targetSeq) {
        clearTimeout(timer);
        client.ws.off('message', onMsg);
        resolve();
      }
    };
    client.ws.on('message', onMsg);
  });
}

beforeAll(async () => {
  await resetAndSeed();
  app = createApp();
  server = http.createServer(app);
  wsManager = attachWebSocketServer(server);

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}`;

  const adminLogin = await request(app).post('/api/auth/login').send({
    email: 'admin@test.krikbuzz.live',
    password: 'AdminPassword123!',
  });
  adminToken = adminLogin.body.token;

  const fanSignup = await request(app).post('/api/auth/signup').send({
    name: 'WS Test Fan',
    email: 'wsfan@example.com',
    password: 'Password123!',
  });
  fanToken = fanSignup.body.token;
});

afterAll(async () => {
  await simulatorService.stopAllSimulators();
  wsManager.close();
  await new Promise((resolve) => server.close(resolve));
  await teardown();
});

beforeEach(async () => {
  await simulatorService.stopAllSimulators();
  await simulatorService.resetMatch('demo');
});

describe('Cricket Scoring Engine & Simulator (M2)', () => {
  it('enforces admin-only RBAC on POST /api/matches/:id/simulate', async () => {
    const noAuth = await request(app).post('/api/matches/demo/simulate').send({ action: 'step' });
    expect(noAuth.status).toBe(401);

    const fanRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ action: 'step' });
    expect(fanRes.status).toBe(403);

    const adminRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step', event: { eventType: 'run', runsOffBat: 4 } });
    expect(adminRes.status).toBe(201);
    expect(adminRes.body.seq).toBe(1);
    expect(adminRes.body.ball.runsOffBat).toBe(4);
    expect(adminRes.body.match.currentInnings.runs).toBe(4);
    expect(adminRes.body.match.currentInnings.overs).toBe('0.1');
  });

  it('accurately tracks wides, no-balls, byes, leg byes, wickets, and over transitions', async () => {
    const step = async (event) => {
      const res = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'step', event });
      expect(res.status).toBe(201);
      return res.body;
    };

    // 1. Wide (+1, illegal) -> 1/0 (0.0)
    let r = await step({ eventType: 'wide', extraRuns: 1 });
    expect(r.ball.isLegal).toBe(false);
    expect(r.match.currentInnings.runs).toBe(1);
    expect(r.match.currentInnings.wides).toBe(1);
    expect(r.match.currentInnings.overs).toBe('0.0');

    // 2. No-ball + 4 off bat (+5, illegal) -> 6/0 (0.0)
    r = await step({ eventType: 'no_ball', extraRuns: 1, runsOffBat: 4 });
    expect(r.ball.isLegal).toBe(false);
    expect(r.match.currentInnings.runs).toBe(6);
    expect(r.match.currentInnings.noBalls).toBe(1);
    expect(r.match.currentInnings.fours).toBe(1);
    expect(r.match.currentInnings.overs).toBe('0.0');

    // 3. Legal ball 1: Six -> 12/0 (0.1)
    r = await step({ eventType: 'run', runsOffBat: 6 });
    expect(r.match.currentInnings.overs).toBe('0.1');
    expect(r.match.currentInnings.sixes).toBe(1);

    // 4. Legal ball 2: Bye (+1) -> 13/0 (0.2)
    r = await step({ eventType: 'bye', extraRuns: 1 });
    expect(r.match.currentInnings.byes).toBe(1);
    expect(r.match.currentInnings.overs).toBe('0.2');

    // 5. Legal ball 3: Leg Bye (+2) -> 15/0 (0.3)
    r = await step({ eventType: 'leg_bye', extraRuns: 2 });
    expect(r.match.currentInnings.legByes).toBe(2);
    expect(r.match.currentInnings.overs).toBe('0.3');

    // 6. Legal ball 4: Wicket -> 15/1 (0.4)
    const strikerBefore = r.match.currentInnings.striker;
    r = await step({ eventType: 'wicket', isWicket: true, wicketType: 'Bowled' });
    expect(r.match.currentInnings.wickets).toBe(1);
    expect(r.match.currentInnings.overs).toBe('0.4');
    expect(r.match.currentInnings.striker).not.toBe(strikerBefore);

    // 7. Legal ball 5: Single -> 16/1 (0.5)
    r = await step({ eventType: 'run', runsOffBat: 1 });
    expect(r.match.currentInnings.overs).toBe('0.5');

    // 8. Legal ball 6: Dot -> 16/1 (1.0), over completed & bowler changed!
    const bowlerBefore = r.match.currentInnings.bowler;
    r = await step({ eventType: 'run', runsOffBat: 0 });
    expect(r.overCompleted).toBe(true);
    expect(r.match.currentInnings.overs).toBe('1.0');
    expect(r.match.currentInnings.bowler).not.toBe(bowlerBefore);
    expect(r.match.currentInnings.extras).toBe(5); // 1 WD + 1 NB + 1 B + 2 LB

    // GET /api/matches/demo/balls?since=3 returns seq 4..8 ascending
    const ballsRes = await request(app).get('/api/matches/demo/balls?since=3');
    expect(ballsRes.status).toBe(200);
    expect(ballsRes.body.balls.map((b) => b.seq)).toEqual([4, 5, 6, 7, 8]);
  });

  it('validates since query param on /api/matches/:id/balls', async () => {
    const res = await request(app).get('/api/matches/demo/balls?since=-5');
    expect(res.status).toBe(400);
    const bad = await request(app).get('/api/matches/demo/balls?since=abc');
    expect(bad.status).toBe(400);
  });

  it('handles innings transition on 10 wickets and match completion on target chase', async () => {
    // Take 10 wickets in innings 1 after scoring 6 runs
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 6 });
    let last;
    for (let i = 0; i < 10; i++) {
      last = await simulatorService.simulateOneBall('demo', { eventType: 'wicket', isWicket: true });
    }
    expect(last.inningsCompleted).toBe(true);
    expect(last.match.currentInningsNo).toBe(2);
    expect(last.match.currentInnings.battingTeam).toBe('Australia');
    expect(last.match.currentInnings.target).toBe(7);

    // Chase target: 6 + 1
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 6 });
    const win = await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 1 });
    expect(win.match.status).toBe('completed');
    expect(win.match.winner).toBe('Australia');
    expect(win.match.resultSummary).toMatch(/won by 10 wickets/i);
  });

  it('assigns strictly unique increasing seq under concurrent simulation calls', async () => {
    const results = await Promise.all([
      simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 1 }),
      simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 2 }),
      simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 4 }),
      simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 0 }),
      simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 6 }),
    ]);

    const seqs = results.map((r) => r.ball.seq).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5]);
  });

  it('prevents duplicate simulator instances from starting for the same match', async () => {
    const first = await simulatorService.startSimulator('demo', 3000);
    const second = await simulatorService.startSimulator('demo', 3000);
    expect(first.running).toBe(true);
    expect(second.alreadyRunning).toBe(true);
    await simulatorService.stopSimulator('demo');
  });
});

describe('WebSocket Broadcast & Replay (M3)', () => {
  it('rejects unauthenticated WebSocket connections', async () => {
    await expect(connectWs({ matchId: 'demo', since: 0 })).rejects.toThrow(/401|Unexpected server response/);
    await expect(connectWs({ matchId: 'demo', since: 0, token: 'invalid.token' })).rejects.toThrow(
      /401|Unexpected server response/
    );
  });

  it('broadcasts live balls in ascending order to multiple concurrent clients', async () => {
    const c1 = await connectWs({ matchId: 'demo', since: 0, token: fanToken });
    const c2 = await connectWs({ matchId: 'demo', since: 0, token: adminToken });

    await Promise.all([waitForReplayComplete(c1), waitForReplayComplete(c2)]);

    for (let i = 1; i <= 5; i++) {
      await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: i % 4 });
    }

    await Promise.all([waitForBallSeq(c1, 5), waitForBallSeq(c2, 5)]);

    expect(c1.ballSeqs).toEqual([1, 2, 3, 4, 5]);
    expect(c2.ballSeqs).toEqual([1, 2, 3, 4, 5]);

    c1.ws.close();
    c2.ws.close();
  });

  it('replays missed balls on reconnect with zero duplicates and continues live stream', async () => {
    // Emit balls 1..3 before client connects with since=1
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 1 });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 2 });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 4 });

    const client = await connectWs({ matchId: 'demo', since: 1, token: fanToken });
    const replayDone = await waitForReplayComplete(client);

    expect(replayDone.replayedCount).toBe(2);
    expect(client.ballSeqs).toEqual([2, 3]);

    // Now emit balls 4 and 5 live
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 6 });
    await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 0 });
    await waitForBallSeq(client, 5);

    expect(client.ballSeqs).toEqual([2, 3, 4, 5]);
    client.ws.close();
  });

  it('prevents replay/live race duplicates when balls commit concurrently during connect', async () => {
    // Seed balls 1..10
    for (let i = 0; i < 10; i++) {
      await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 1 });
    }

    // Start connecting with since=0 and immediately fire 5 more balls concurrently
    const connectPromise = connectWs({ matchId: 'demo', since: 0, token: fanToken });
    const liveWrites = Promise.all([
      simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 2 }),
      simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 4 }),
      simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 1 }),
      simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 6 }),
      simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 0 }),
    ]);

    const [client] = await Promise.all([connectPromise, liveWrites]);
    await waitForReplayComplete(client);
    await waitForBallSeq(client, 15);

    const expected = Array.from({ length: 15 }, (_, i) => i + 1);
    expect(client.ballSeqs).toEqual(expected);
    // Double check uniqueness
    expect(new Set(client.ballSeqs).size).toBe(15);

    client.ws.close();
  });
});
