const jwt = require('jsonwebtoken');
const env = require('../config/env');
const db = require('../db');
const HttpError = require('../utils/httpError');

function extractBearerToken(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

async function resolveUserFromToken(token) {
  const payload = jwt.verify(token, env.jwtSecret);
  if (!payload || !payload.sub) {
    throw new HttpError(401, 'Invalid authentication token.');
  }
  const result = await db.query(
    'SELECT id, name, email, role, created_at FROM users WHERE id = $1',
    [payload.sub]
  );
  if (result.rows.length === 0) {
    throw new HttpError(401, 'User account not found.');
  }
  const row = result.rows[0];
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
  };
}

async function authenticate(req, _res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new HttpError(401, 'Authentication token required.');
    }
    req.user = await resolveUserFromToken(token);
    next();
  } catch (err) {
    if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
      return next(new HttpError(401, 'Invalid or expired authentication token.'));
    }
    next(err);
  }
}

async function optionalAuth(req, _res, next) {
  try {
    const token = extractBearerToken(req);
    if (token) {
      req.user = await resolveUserFromToken(token);
    }
    next();
  } catch {
    next();
  }
}

function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new HttpError(401, 'Authentication required.'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(new HttpError(403, 'Forbidden: insufficient role permissions.'));
    }
    next();
  };
}

module.exports = {
  extractBearerToken,
  resolveUserFromToken,
  authenticate,
  optionalAuth,
  requireRole,
};
