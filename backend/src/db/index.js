const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const env = require('../config/env');
const logger = require('../utils/logger');

let pool = null;
let pglite = null;
let pgliteChain = Promise.resolve();
let initialized = false;

function serializePglite(fn) {
  const next = pgliteChain.then(fn, fn);
  pgliteChain = next.catch(() => {});
  return next;
}

async function initDb() {
  if (initialized) return;

  if (env.usePglite) {
    const { PGlite } = require('@electric-sql/pglite');
    const dataDir = env.isTest ? 'memory://' : env.pgliteDataDir;
    if (dataDir !== 'memory://') {
      fs.mkdirSync(path.dirname(dataDir), { recursive: true });
    }
    pglite = new PGlite(dataDir);
    await pglite.waitReady;
    logger.info('Connected to embedded PostgreSQL (PGlite)', { dataDir });
  } else {
    if (!env.databaseUrl) {
      throw new Error('DATABASE_URL is required when USE_PGLITE is not true.');
    }
    pool = new Pool({
      connectionString: env.databaseUrl,
      ssl: env.databaseSsl ? { rejectUnauthorized: false } : false,
      max: 15,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });
    pool.on('error', (err) => {
      logger.error('Unexpected PostgreSQL pool error', { message: err.message });
    });
    await pool.query('SELECT 1');
    logger.info('Connected to PostgreSQL pool', {
      ssl: env.databaseSsl,
      supabase: env.isSupabaseUrl,
    });
  }

  initialized = true;
}

async function query(text, params = []) {
  if (!initialized) {
    await initDb();
  }
  if (pglite) {
    return serializePglite(() => pglite.query(text, params));
  }
  return pool.query(text, params);
}

async function exec(sqlText) {
  if (!initialized) {
    await initDb();
  }
  if (pglite) {
    return serializePglite(() => pglite.exec(sqlText));
  }
  return pool.query(sqlText);
}

async function withTransaction(callback) {
  if (!initialized) {
    await initDb();
  }

  if (pglite) {
    return serializePglite(async () => {
      await pglite.query('BEGIN');
      const client = {
        query: (text, params = []) => pglite.query(text, params),
      };
      try {
        const result = await callback(client);
        await pglite.query('COMMIT');
        return result;
      } catch (err) {
        await pglite.query('ROLLBACK');
        throw err;
      }
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function closeDb() {
  if (pglite) {
    await pglite.close();
    pglite = null;
  }
  if (pool) {
    await pool.end();
    pool = null;
  }
  initialized = false;
}

function isUsingPglite() {
  return Boolean(pglite);
}

module.exports = {
  initDb,
  query,
  exec,
  withTransaction,
  closeDb,
  isUsingPglite,
};
