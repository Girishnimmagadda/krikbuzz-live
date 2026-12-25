const env = require('../config/env');

function format(level, message, meta) {
  const ts = new Date().toISOString();
  const payload = meta ? ` ${JSON.stringify(meta)}` : '';
  return `[${ts}] [${level}] ${message}${payload}`;
}

module.exports = {
  info: (message, meta) => {
    if (!env.isTest) console.log(format('INFO', message, meta));
  },
  warn: (message, meta) => {
    if (!env.isTest) console.warn(format('WARN', message, meta));
  },
  error: (message, meta) => {
    if (!env.isTest) console.error(format('ERROR', message, meta));
  },
};
