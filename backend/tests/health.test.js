const request = require('supertest');
const createApp = require('../src/app');
const { resetAndSeed, teardown } = require('./setup');

let app;

beforeAll(async () => {
  await resetAndSeed();
  app = createApp();
});

afterAll(async () => {
  await teardown();
});

describe('GET /api/health', () => {
  it('returns exact {"status":"ok"}', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});
