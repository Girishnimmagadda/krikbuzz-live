const request = require('supertest');
const createApp = require('../src/app');
const { resetAndSeed, teardown, db } = require('./setup');
const simulatorService = require('../src/services/simulator.service');

let app;
let fan1;
let fan2;
const originalFetch = global.fetch;

function mockGemini(responder) {
  global.fetch = jest.fn(async (url, opts) => {
    const body = JSON.parse(opts.body);
    const prompt = body.contents[0].parts[0].text;
    const output = await responder(prompt);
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

beforeAll(async () => {
  await resetAndSeed();
  app = createApp();

  const r1 = await request(app).post('/api/auth/signup').send({
    name: 'Audit Fan One',
    email: 'audit1@example.com',
    password: 'Password123!',
  });
  const r2 = await request(app).post('/api/auth/signup').send({
    name: 'Audit Fan Two',
    email: 'audit2@example.com',
    password: 'Password123!',
  });
  fan1 = { token: r1.body.token, user: r1.body.user };
  fan2 = { token: r2.body.token, user: r2.body.user };
});

afterAll(async () => {
  global.fetch = originalFetch;
  delete process.env.GEMINI_API_KEY;
  await teardown();
});

beforeEach(async () => {
  global.fetch = originalFetch;
  delete process.env.GEMINI_API_KEY;
  await simulatorService.resetMatch('demo');
  await db.query('DELETE FROM fan_questions');
});

describe('Final Audit — fan_questions, ai_answers, Follow-ups & 10 Custom Questions', () => {
  it('verifies fan_questions and ai_answers tables exist and isolate conversations per user', async () => {
    const tablesRes = await db.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name IN ('fan_questions', 'ai_answers')
       ORDER BY table_name`
    );
    expect(tablesRes.rows.map((r) => r.table_name)).toEqual(['ai_answers', 'fan_questions']);

    // Seed 1 over of real deliveries so top scorer & balls faced are concrete
    const events = [
      { eventType: 'run', runsOffBat: 4 },
      { eventType: 'run', runsOffBat: 6 },
      { eventType: 'run', runsOffBat: 0 },
      { eventType: 'run', runsOffBat: 2 },
      { eventType: 'wicket', isWicket: true, wicketType: 'Caught' },
      { eventType: 'run', runsOffBat: 1 },
    ];
    for (const ev of events) {
      await simulatorService.simulateOneBall('demo', ev);
    }

    // Fan 1 asks Q9 ("Who is the current top scorer?")
    const q9 = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fan1.token}`)
      .send({ question: 'Who is the current top scorer?' });
    expect(q9.status).toBe(200);
    expect(q9.body.questionId).toBeTruthy();
    expect(q9.body.answerId).toBeTruthy();
    expect(q9.body.answer).toContain('R. Sharma');
    expect(q9.body.answer).toContain('12 runs');

    // Fan 1 asks follow-up Q10 ("How many balls has he faced?") linked via parentQuestionId
    const q10 = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fan1.token}`)
      .send({
        question: 'How many balls has he faced?',
        parentQuestionId: q9.body.questionId,
      });
    expect(q10.status).toBe(200);
    expect(q10.body.parentQuestionId).toBe(q9.body.questionId);
    expect(q10.body.answer).toContain('R. Sharma');
    expect(q10.body.answer).toContain('5 balls');

    // Fan 2 tries to link to Fan 1's question -> MUST be rejected (404)!
    const crossUser = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fan2.token}`)
      .send({
        question: 'How many balls has he faced?',
        parentQuestionId: q9.body.questionId,
      });
    expect(crossUser.status).toBe(404);

    // History for Fan 1 contains ONLY Fan 1's 2 questions with follow-up link preserved
    const h1 = await request(app)
      .get('/api/matches/demo/ask/history')
      .set('Authorization', `Bearer ${fan1.token}`);
    expect(h1.status).toBe(200);
    expect(h1.body.count).toBe(2);
    expect(h1.body.history[1].parentQuestionId).toBe(q9.body.questionId);

    // History for Fan 2 is completely empty (strict user isolation!)
    const h2 = await request(app)
      .get('/api/matches/demo/ask/history')
      .set('Authorization', `Bearer ${fan2.token}`);
    expect(h2.status).toBe(200);
    expect(h2.body.count).toBe(0);
  });

  it('tests all 10 custom audit questions cleanly (with fallback for live/prediction and unavailable for general when Gemini fails)', async () => {
    const events = [
      { eventType: 'run', runsOffBat: 4 },
      { eventType: 'run', runsOffBat: 6 },
      { eventType: 'run', runsOffBat: 1 },
      { eventType: 'run', runsOffBat: 0 },
      { eventType: 'run', runsOffBat: 2 },
      { eventType: 'run', runsOffBat: 6 },
    ];
    for (const ev of events) {
      await simulatorService.simulateOneBall('demo', ev);
    }

    // Simulate Gemini HTTP 500 failure to verify question preservation + graceful fallback!
    process.env.GEMINI_API_KEY = 'fake-key-for-error-test';
    mockGemini(async () => ({ __httpError: 500 }));

    const ask = (question) =>
      request(app)
        .post('/api/matches/demo/ask')
        .set('Authorization', `Bearer ${fan1.token}`)
        .send({ question });

    const r1 = await ask('Who is the best player?');
    expect(r1.body.questionType).toBe('live_match');
    expect(r1.body.refused).toBe(false);
    expect(r1.body.status).toBe('fallback');

    const r2 = await ask('Explain the last five balls.');
    expect(r2.body.questionType).toBe('live_match');
    expect(r2.body.answer).toContain('Last 5 verified deliveries');

    const r3 = await ask('What happened in the last over?');
    expect(r3.body.questionType).toBe('live_match');
    expect(r3.body.answer).toContain('19 runs');

    const r4 = await ask('How many sixes might be hit in the next over?');
    expect(r4.body.questionType).toBe('prediction');
    expect(r4.body.isPrediction).toBe(true);
    expect(r4.body.answer).toMatch(/prediction/i);

    const r5 = await ask('Is India playing well?');
    expect(r5.body.questionType).toBe('live_match');
    expect(r5.body.answer).toContain('India');

    const r6 = await ask('What is cricket?');
    expect(r6.body.questionType).toBe('general');
    expect(r6.body.status).toBe('fallback');
    expect(r6.body.source).toBe('cricket_faq_fallback');
    expect(r6.body.answer).toMatch(/bat-and-ball/i);
    expect(r6.body.errorMessage).toContain('500');

    const r7 = await ask('Explain artificial intelligence.');
    expect(r7.body.questionType).toBe('general');
    expect(r7.body.status).toBe('unavailable');

    const r8 = await ask('Tell me a joke.');
    expect(r8.body.questionType).toBe('general');
    expect(r8.body.status).toBe('unavailable');

    const r9 = await ask('Who is the current top scorer?');
    expect(r9.body.questionType).toBe('live_match');
    expect(r9.body.refused).toBe(false);

    const r10 = await ask('How many balls has he faced?');
    expect(r10.body.questionType).toBe('live_match');
    expect(r10.body.answer).toMatch(/ball/i);

    // Confirm ALL 10 questions were persisted in fan_questions even during Gemini 500 error!
    const countRes = await db.query('SELECT COUNT(*)::int AS cnt FROM fan_questions');
    expect(countRes.rows[0].cnt).toBe(10);
  });

  it('routes general questions to Gemini cleanly when mocked API succeeds (no fabricated match stats)', async () => {
    process.env.GEMINI_API_KEY = 'fake-key-for-mock-test';
    mockGemini(async (prompt) => {
      if (prompt.includes('What is cricket?')) {
        expect(prompt).not.toContain('Verified match statistics JSON');
        return { answer: 'Cricket is a bat-and-ball sport played between two teams of eleven.', refused: false, isPrediction: false, citedStats: [] };
      }
      return { answer: 'Mocked AI reply.', refused: false, isPrediction: false, citedStats: [] };
    });

    const res = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fan1.token}`)
      .send({ question: 'What is cricket?' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('generated');
    expect(res.body.source).toBe('gemini_general');
    expect(res.body.answer).toContain('bat-and-ball');
  });

  it('handles Gemini timeout cleanly via AbortController and preserves the question', async () => {
    process.env.GEMINI_API_KEY = 'fake-key-for-timeout-test';
    global.fetch = jest.fn(() => {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      return Promise.reject(err);
    });

    const res = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fan1.token}`)
      .send({ question: 'Tell me a joke.' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('unavailable');
    expect(res.body.errorMessage).toMatch(/timed out/i);

    const saved = await db.query('SELECT question_text FROM fan_questions WHERE id = $1', [
      res.body.questionId,
    ]);
    expect(saved.rows[0].question_text).toBe('Tell me a joke.');
  });
});
