const HttpError = require('../utils/httpError');
const logger = require('../utils/logger');
const env = require('../config/env');

function notFoundHandler(req, _res, next) {
  next(new HttpError(404, `Route not found: ${req.method} ${req.originalUrl}`));
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, _req, res, _next) {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal server error.';
  let details = err.details || undefined;

  if (err.type === 'entity.parse.failed') {
    statusCode = 400;
    message = 'Invalid JSON request body.';
  } else if (err.code === '23505') {
    statusCode = 409;
    message = 'Resource already exists.';
  } else if (err.code === '23503' || err.code === '22P02' || err.code === '23514') {
    statusCode = 400;
    message = 'Invalid database input or constraint violation.';
  }

  if (statusCode >= 500) {
    logger.error('Unhandled server error', {
      message: err.message,
      code: err.code,
      stack: env.isProd ? undefined : err.stack,
    });
    if (env.isProd) {
      message = 'Internal server error.';
    }
  }

  const body = { error: message };
  if (details) body.details = details;
  res.status(statusCode).json(body);
}

module.exports = { notFoundHandler, errorHandler };
