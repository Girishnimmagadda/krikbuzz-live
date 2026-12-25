const fs = require('fs');
const path = require('path');
const db = require('./index');
const logger = require('../utils/logger');

const MIGRATIONS_DIR = path.resolve(__dirname, 'migrations');

async function runMigrations() {
  await db.initDb();

  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const appliedRes = await db.query('SELECT filename FROM schema_migrations');
  const applied = new Set(appliedRes.rows.map((r) => r.filename));

  const newlyApplied = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');

    await db.withTransaction(async (client) => {
      // Split carefully is unnecessary if exec handles multi-statement SQL;
      // PGlite supports multi-statement in exec via direct query, pg Pool supports simple query protocol.
      await client.query('SELECT 1');
      if (db.isUsingPglite()) {
        // Run statement by statement on PGlite transaction client
        const statements = sql
          .split(/;\s*(?:\r?\n|$)/)
          .map((s) => s.trim())
          .filter(Boolean);
        for (const stmt of statements) {
          await client.query(stmt);
        }
      } else {
        await client.query(sql);
      }
      await client.query(
        'INSERT INTO schema_migrations (filename) VALUES ($1)',
        [file]
      );
    });

    newlyApplied.push(file);
    logger.info('Applied database migration', { file });
  }

  return newlyApplied;
}

if (require.main === module) {
  runMigrations()
    .then((applied) => {
      console.log(`Migrations complete. Newly applied: ${applied.length}`);
      return db.closeDb();
    })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}

module.exports = { runMigrations };
