const request = require('supertest');
const createApp = require('../src/app');
const { resetAndSeed, teardown, db } = require('./setup');

let app;

beforeAll(async () => {
  await resetAndSeed();
  app = createApp();
});

afterAll(async () => {
  await teardown();
});

describe('Matches & Schema Constraints (Phase 1)', () => {
  it('lists the seeded live demo match with ID "demo"', async () => {
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.matches)).toBe(true);

    const demo = res.body.matches.find((m) => m.id === 'demo');
    expect(demo).toBeDefined();
    expect(demo.status).toBe('live');
    expect(demo.currentInnings).toBeDefined();
    expect(demo.currentInnings.overs).toBe('0.0');
    expect(demo.currentInnings.runs).toBe(0);
    expect(demo.currentInnings.wickets).toBe(0);
  });

  it('returns 404 for unknown match id', async () => {
    const res = await request(app).get('/api/matches/does-not-exist');
    expect(res.status).toBe(404);
  });

  it('prevents duplicate ball sequence numbers via UNIQUE constraint', async () => {
    const ballSql = `
      INSERT INTO balls (
        id, match_id, innings_no, seq, over_no, ball_in_over, is_legal,
        event_type, runs_off_bat, extra_runs, total_runs, is_wicket,
        batter, bowler, description, team_runs_after, wickets_after, overs_after
      ) VALUES (
        $1, 'demo', 1, 1, 1, 1, TRUE,
        'run', 4, 0, 4, FALSE,
        'V. Kohli', 'P. Cummins', 'Four through covers', 4, 0, '0.1'
      )
    `;
    await db.query(ballSql, ['00000000-0000-0000-0000-000000000001']);
    await expect(
      db.query(ballSql, ['00000000-0000-0000-0000-000000000002'])
    ).rejects.toThrow();
  });

  it('prevents duplicate predictions for same user, innings, and over', async () => {
    const signup = await request(app).post('/api/auth/signup').send({
      name: 'Predictor User',
      email: 'predictor@example.com',
      password: 'Password123!',
    });
    const userId = signup.body.user.id;
    const predSql = `
      INSERT INTO predictions (
        id, user_id, match_id, innings_no, over_no, bucket_label, bucket_index
      ) VALUES ($1, $2, 'demo', 1, 2, '6-10', 1)
    `;
    await db.query(predSql, ['00000000-0000-0000-0000-000000000011', userId]);
    await expect(
      db.query(predSql, ['00000000-0000-0000-0000-000000000012', userId])
    ).rejects.toThrow();
  });
});
