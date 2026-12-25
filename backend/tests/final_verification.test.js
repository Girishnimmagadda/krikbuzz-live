const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const request = require('supertest');
const { PGlite } = require('@electric-sql/pglite');
const createApp = require('../src/app');
const { resetAndSeed, teardown, db } = require('./setup');
const simulatorService = require('../src/services/simulator.service');

let app;
let adminToken;
let fanA;
let fanB;

beforeAll(async () => {
  await resetAndSeed();
  app = createApp();

  const adminLogin = await request(app).post('/api/auth/login').send({
    email: 'admin@test.krikbuzz.live',
    password: 'AdminPassword123!',
  });
  adminToken = adminLogin.body.token;

  const rA = await request(app).post('/api/auth/signup').send({
    name: 'Private Fan A',
    email: 'privatea@example.com',
    password: 'Password123!',
  });
  const rB = await request(app).post('/api/auth/signup').send({
    name: 'Private Fan B',
    email: 'privateb@example.com',
    password: 'Password123!',
  });
  fanA = { token: rA.body.token, user: rA.body.user };
  fanB = { token: rB.body.token, user: rB.body.user };
});

afterAll(async () => {
  await teardown();
});

beforeEach(async () => {
  await simulatorService.resetMatch('demo');
  await db.query('DELETE FROM fan_questions');
});

describe('Final Verification — Admin Q&A Access, Privacy & Restart Persistence', () => {
  it('allows admin to view all fan questions while blocking normal fans (403) and isolating self history', async () => {
    const qA = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ question: 'What is the current score?' });
    expect(qA.status).toBe(200);

    const qB = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ question: 'How many extras so far?' });
    expect(qB.status).toBe(200);

    // Normal fan A CANNOT view scope=all (403 Forbidden)
    const fanAllAttempt = await request(app)
      .get('/api/matches/demo/ask/history?scope=all')
      .set('Authorization', `Bearer ${fanA.token}`);
    expect(fanAllAttempt.status).toBe(403);

    // Normal fan A self-history contains ONLY Fan A's question
    const fanASelf = await request(app)
      .get('/api/matches/demo/ask/history')
      .set('Authorization', `Bearer ${fanA.token}`);
    expect(fanASelf.status).toBe(200);
    expect(fanASelf.body.scope).toBe('self');
    expect(fanASelf.body.count).toBe(1);
    expect(fanASelf.body.history[0].question).toBe('What is the current score?');

    // Normal fan B self-history contains ONLY Fan B's question
    const fanBSelf = await request(app)
      .get('/api/matches/demo/ask/history')
      .set('Authorization', `Bearer ${fanB.token}`);
    expect(fanBSelf.status).toBe(200);
    expect(fanBSelf.body.count).toBe(1);
    expect(fanBSelf.body.history[0].question).toBe('How many extras so far?');

    // Normal fan B CANNOT link a follow-up to Fan A's private question (404)
    const hijack = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ question: 'Follow up?', parentQuestionId: qA.body.questionId });
    expect(hijack.status).toBe(404);

    // Admin CAN view ALL fan questions across both accounts
    const adminAll = await request(app)
      .get('/api/matches/demo/ask/history?scope=all')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminAll.status).toBe(200);
    expect(adminAll.body.scope).toBe('all');
    expect(adminAll.body.count).toBe(2);
    const emails = adminAll.body.history.map((h) => h.userEmail).sort();
    expect(emails).toEqual(['privatea@example.com', 'privateb@example.com']);
  });

  it('persists fan_questions and ai_answers cleanly across graceful DB close and reopen (restart)', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-persist-'));
    const migDir = path.resolve(__dirname, '../src/db/migrations');
    const qId = crypto.randomUUID();
    const aId = crypto.randomUUID();
    const uId = crypto.randomUUID();

    try {
      // Session 1: boot DB, run all migrations, insert question + AI answer, close cleanly
      const pg1 = new PGlite(tempDir);
      await pg1.waitReady;
      for (const file of ['001_init.sql', '002_prediction_buckets.sql', '003_fan_questions_ai_answers.sql']) {
        const sql = fs.readFileSync(path.join(migDir, file), 'utf8');
        for (const stmt of sql.split(/;\s*(?:\r?\n|$)/).map((s) => s.trim()).filter(Boolean)) {
          await pg1.query(stmt);
        }
      }
      await pg1.query(
        'INSERT INTO users (id, name, email, password_hash, role) VALUES ($1,$2,$3,$4,$5)',
        [uId, 'Persist Fan', 'persist@example.com', 'hash', 'fan']
      );
      await pg1.query(
        'INSERT INTO matches (id, title, team_a, team_b, team_a_short, team_b_short) VALUES ($1,$2,$3,$4,$5,$6)',
        ['demo', 'Demo Match', 'India', 'Australia', 'IND', 'AUS']
      );
      await pg1.query(
        `INSERT INTO fan_questions (id, match_id, user_id, question_text, question_type, snapshot_seq)
         VALUES ($1, 'demo', $2, 'Who is batting?', 'live_match', 5)`,
        [qId, uId]
      );
      await pg1.query(
        `INSERT INTO ai_answers (id, question_id, match_id, user_id, answer_text, status, source)
         VALUES ($1, $2, 'demo', $3, 'India is batting at 12/0.', 'generated', 'gemini_grounded')`,
        [aId, qId, uId]
      );
      await pg1.close();

      // Session 2: reopen exact same data directory (simulating backend restart!)
      const pg2 = new PGlite(tempDir);
      await pg2.waitReady;
      const joined = await pg2.query(
        `SELECT q.question_text, a.answer_text, a.status, a.source
         FROM fan_questions q
         INNER JOIN ai_answers a ON a.question_id = q.id
         WHERE q.id = $1`,
        [qId]
      );
      expect(joined.rows).toHaveLength(1);
      expect(joined.rows[0]).toEqual({
        question_text: 'Who is batting?',
        answer_text: 'India is batting at 12/0.',
        status: 'generated',
        source: 'gemini_grounded',
      });
      await pg2.close();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
