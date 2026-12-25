const express = require('express');
const request = require('supertest');
const createApp = require('../src/app');
const { resetAndSeed, teardown, db } = require('./setup');
const { requireRole, authenticate } = require('../src/middleware/auth');
const { errorHandler } = require('../src/middleware/errorHandler');

let app;
let rbacApp;

beforeAll(async () => {
  await resetAndSeed();
  app = createApp();
  rbacApp = express();
  rbacApp.get('/api/_test/admin-only', authenticate, requireRole('admin'), (req, res) => {
    res.json({ ok: true, role: req.user.role });
  });
  rbacApp.use(errorHandler);
});

afterAll(async () => {
  await teardown();
});

describe('Authentication & RBAC (M1)', () => {
  it('signs up a new user with role forced to fan even if admin is requested', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'Rohit Fan',
      email: 'rohit@example.com',
      password: 'Password123!',
      role: 'admin',
    });

    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).toMatchObject({
      name: 'Rohit Fan',
      email: 'rohit@example.com',
      role: 'fan',
    });
    expect(res.body.user.password_hash).toBeUndefined();
  });

  it('rejects duplicate email signup with 409 (case-insensitive)', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'Rohit Duplicate',
      email: 'ROHIT@EXAMPLE.COM',
      password: 'Password123!',
    });
    expect(res.status).toBe(409);
  });

  it('returns 400 for malformed JSON bodies', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{bad json');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/invalid json/i);
  });

  it('rejects invalid signup payloads with 400', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'A',
      email: 'not-an-email',
      password: 'short',
    });
    expect(res.status).toBe(400);
    expect(Array.isArray(res.body.details)).toBe(true);
  });

  it('logs in valid fan user and returns token + user', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: 'rohit@example.com',
      password: 'Password123!',
    });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user.role).toBe('fan');
  });

  it('rejects wrong password with 401', async () => {
    const res = await request(app).post('/api/auth/login').send({
      email: 'rohit@example.com',
      password: 'WrongPassword!',
    });
    expect(res.status).toBe(401);
  });

  it('enforces Bearer token on /api/auth/me', async () => {
    const noToken = await request(app).get('/api/auth/me');
    expect(noToken.status).toBe(401);

    const badToken = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(badToken.status).toBe(401);

    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'rohit@example.com',
      password: 'Password123!',
    });

    const okRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.token}`);
    expect(okRes.status).toBe(200);
    expect(okRes.body.user.email).toBe('rohit@example.com');
  });

  it('blocks fan from admin route (403) and allows seeded admin (200)', async () => {
    const fanLogin = await request(app).post('/api/auth/login').send({
      email: 'rohit@example.com',
      password: 'Password123!',
    });

    const fanRes = await request(rbacApp)
      .get('/api/_test/admin-only')
      .set('Authorization', `Bearer ${fanLogin.body.token}`);
    expect(fanRes.status).toBe(403);

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: 'admin@test.krikbuzz.live',
      password: 'AdminPassword123!',
    });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.role).toBe('admin');

    const adminRes = await request(rbacApp)
      .get('/api/_test/admin-only')
      .set('Authorization', `Bearer ${adminLogin.body.token}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body).toEqual({ ok: true, role: 'admin' });
  });

  it('enforces database constraints for invalid roles', async () => {
    await expect(
      db.query(
        `INSERT INTO users (id, name, email, password_hash, role)
         VALUES ('00000000-0000-0000-0000-000000000099', 'Bad', 'bad@example.com', 'hash', 'superadmin')`
      )
    ).rejects.toThrow();
  });
});
