const request = require('supertest');
const createApp = require('../src/app');
const { resetAndSeed, teardown, db } = require('./setup');
const geminiService = require('../src/services/gemini.service');
const simulatorService = require('../src/services/simulator.service');

let app;
let fanToken;
const originalFetch = global.fetch;

beforeAll(async () => {
  await resetAndSeed();
  app = createApp();
  const res = await request(app).post('/api/auth/signup').send({
    name: 'Rate Limit Fan',
    email: 'ratelimitfan@example.com',
    password: 'Password123!',
  });
  fanToken = res.body.token;
});

afterAll(async () => {
  global.fetch = originalFetch;
  delete process.env.GEMINI_API_KEY;
  process.env.AI_COMMENTARY_MODE = 'smart';
  process.env.AI_COMMENTARY_EVERY_N_BALLS = '1';
  process.env.AI_COMMENTARY_MIN_INTERVAL_MS = '0';
  process.env.AI_COOLDOWN_ON_429_MS = '500';
  await teardown();
});

beforeEach(async () => {
  global.fetch = originalFetch;
  process.env.GEMINI_API_KEY = 'secret-test-key-never-expose';
  process.env.AI_COMMENTARY_MODE = 'smart';
  process.env.AI_COMMENTARY_EVERY_N_BALLS = '6';
  process.env.AI_COMMENTARY_MIN_INTERVAL_MS = '15000';
  process.env.AI_BACKOFF_BASE_MS = '15';
  process.env.AI_COOLDOWN_ON_429_MS = '5000';
  geminiService.resetGeminiRuntimeStateForTest();
  await simulatorService.resetMatch('demo');
  await db.query('DELETE FROM fan_questions');
});

describe('Gemini Rate-Limit Protection, Throttling, Caching & Priority', () => {
  it('skips routine balls in smart mode and enforces minIntervalMs cooldown between commentary calls', () => {
    const routineBall = { seq: 1, runsOffBat: 1, isWicket: false, isLegal: true, ballInOver: 1 };
    expect(geminiService.shouldGenerateCommentary(routineBall)).toEqual({
      allowed: false,
      reason: 'skipped_routine_ball',
    });

    const fourBall = { seq: 2, runsOffBat: 4, isWicket: false, isLegal: true, ballInOver: 2 };
    expect(geminiService.shouldGenerateCommentary(fourBall)).toEqual({
      allowed: true,
      reason: 'key_moment',
    });

    const sixthBall = { seq: 6, runsOffBat: 0, isWicket: false, isLegal: true, ballInOver: 6 };
    expect(geminiService.shouldGenerateCommentary(sixthBall).allowed).toBe(true);
  });

  it('caches reusable general knowledge answers and deduplicates concurrent identical requests', async () => {
    let callCount = 0;
    global.fetch = jest.fn(async () => {
      callCount += 1;
      await new Promise((r) => setTimeout(r, 40));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      answer: 'Cricket is a bat-and-ball sport.',
                      refused: false,
                      isPrediction: false,
                      citedStats: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    });

    // Fire 3 concurrent identical general questions -> MUST trigger ONLY 1 Gemini call!
    const [r1, r2, r3] = await Promise.all([
      geminiService.askGeminiQuestion({ question: 'What is cricket?', questionType: 'general' }),
      geminiService.askGeminiQuestion({ question: 'What is cricket?', questionType: 'general' }),
      geminiService.askGeminiQuestion({ question: 'what is cricket?', questionType: 'general' }),
    ]);
    expect(callCount).toBe(1);
    expect(r1.answer).toContain('bat-and-ball');
    expect(r2.answer).toContain('bat-and-ball');
    expect(r3.answer).toContain('bat-and-ball');

    // Subsequent call hits TTL cache -> still ONLY 1 Gemini call!
    const r4 = await geminiService.askGeminiQuestion({
      question: 'WHAT IS CRICKET?',
      questionType: 'general',
    });
    expect(callCount).toBe(1);
    expect(r4.fromCache).toBe(true);
  });

  it('retries HTTP 429 with exponential backoff for user Ask and activates commentary cooldown', async () => {
    const timestamps = [];
    global.fetch = jest.fn(async () => {
      timestamps.push(Date.now());
      if (timestamps.length < 3) {
        return { ok: false, status: 429, headers: { get: () => null }, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      answer: 'Recovered after 429 backoff.',
                      refused: false,
                      isPrediction: false,
                      citedStats: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    });

    const res = await geminiService.askGeminiQuestion({
      question: 'Explain artificial intelligence.',
      questionType: 'general',
    });

    expect(res.ok).toBe(true);
    expect(res.answer).toBe('Recovered after 429 backoff.');
    expect(timestamps).toHaveLength(3);
    // Commentary cooldown activated after seeing 429!
    expect(geminiService.getGeminiRuntimeStats().commentaryCooldownActive).toBe(true);
    expect(
      geminiService.shouldGenerateCommentary({
        seq: 6,
        runsOffBat: 6,
        isWicket: false,
        isLegal: true,
        ballInOver: 6,
      })
    ).toEqual({ allowed: false, reason: 'cooldown_429' });
  });

  it('keeps scoreboard updates working during sustained HTTP 429 failures and never exposes API key', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      json: async () => ({}),
    }));

    // Scoreboard updates smoothly even while Gemini returns 429
    const s1 = await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 4 });
    const s2 = await simulatorService.simulateOneBall('demo', { eventType: 'run', runsOffBat: 2 });
    expect(s1.match.currentInnings.runs).toBe(4);
    expect(s2.match.currentInnings.runs).toBe(6);

    // Live match question preserves verified PostgreSQL answer
    const cricketRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ question: 'Who is the current top scorer?' });
    expect(cricketRes.status).toBe(200);
    expect(cricketRes.body.status).toBe('fallback');
    expect(cricketRes.body.answer).toContain('6 runs');
    expect(JSON.stringify(cricketRes.body)).not.toContain('secret-test-key-never-expose');

    // General question returns clear temporary-unavailable message (no invented answer!)
    const generalRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ question: 'Explain quantum computing.' });
    expect(generalRes.status).toBe(200);
    expect(generalRes.body.status).toBe('unavailable');
    expect(generalRes.body.answer).toMatch(/temporarily unavailable/i);
    expect(JSON.stringify(generalRes.body)).not.toContain('secret-test-key-never-expose');
  });

  it('prioritizes active user Ask the Match calls over optional background commentary', async () => {
    let releaseAsk;
    global.fetch = jest.fn(
      () =>
        new Promise((resolve) => {
          releaseAsk = () =>
            resolve({
              ok: true,
              status: 200,
              json: async () => ({
                candidates: [
                  {
                    content: {
                      parts: [
                        {
                          text: JSON.stringify({
                            answer: 'User Q wins priority.',
                            refused: false,
                            isPrediction: false,
                            citedStats: [],
                          }),
                        },
                      ],
                    },
                  },
                ],
              }),
            });
        })
    );

    const askPromise = geminiService.askGeminiQuestion({
      question: 'What is cricket?',
      questionType: 'general',
    });

    // While user Ask is in flight, background commentary MUST yield!
    await new Promise((r) => setTimeout(r, 15));
    expect(
      geminiService.shouldGenerateCommentary({
        seq: 6,
        runsOffBat: 6,
        isWicket: false,
        isLegal: true,
        ballInOver: 6,
      })
    ).toEqual({ allowed: false, reason: 'yield_to_user_ask' });

    releaseAsk();
    const res = await askPromise;
    expect(res.ok).toBe(true);
    expect(res.answer).toBe('User Q wins priority.');
  });
});
