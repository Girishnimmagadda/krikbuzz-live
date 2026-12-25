const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const db = require('../db');
const env = require('../config/env');
const HttpError = require('../utils/httpError');

function serializeUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
  };
}

function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn }
  );
}

async function signup({ name, email, password }) {
  const normalizedEmail = email.toLowerCase().trim();
  const cleanName = name.trim();

  const existing = await db.query('SELECT id FROM users WHERE email = $1', [normalizedEmail]);
  if (existing.rows.length > 0) {
    throw new HttpError(409, 'An account with this email already exists.');
  }

  const id = crypto.randomUUID();
  const saltRounds = env.isTest ? 4 : 12;
  const passwordHash = await bcrypt.hash(password, saltRounds);

  // Public signup ALWAYS assigns the 'fan' role — never 'admin'.
  const result = await db.query(
    `INSERT INTO users (id, name, email, password_hash, role)
     VALUES ($1, $2, $3, $4, 'fan')
     RETURNING id, name, email, role, created_at`,
    [id, cleanName, normalizedEmail, passwordHash]
  );

  const user = serializeUser(result.rows[0]);
  const token = signToken(user);
  return { token, user };
}

async function login({ email, password }) {
  const normalizedEmail = email.toLowerCase().trim();
  const result = await db.query(
    'SELECT id, name, email, password_hash, role, created_at FROM users WHERE email = $1',
    [normalizedEmail]
  );

  if (result.rows.length === 0) {
    throw new HttpError(401, 'Invalid email or password.');
  }

  const row = result.rows[0];
  const valid = await bcrypt.compare(password, row.password_hash);
  if (!valid) {
    throw new HttpError(401, 'Invalid email or password.');
  }

  const user = serializeUser(row);
  const token = signToken(user);
  return { token, user };
}

module.exports = { signup, login, signToken, serializeUser };
