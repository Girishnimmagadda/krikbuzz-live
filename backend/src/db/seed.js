const crypto = require('crypto');
const bcrypt = require('bcrypt');
const db = require('./index');
const { runMigrations } = require('./migrate');
const env = require('../config/env');
const logger = require('../utils/logger');

const DEMO_MATCH_ID = 'demo';

async function seedAdmin() {
  const { name, email, password } = env.adminSeed;
  if (!email || !password) {
    logger.warn('Skipping admin seed: ADMIN_EMAIL or ADMIN_PASSWORD not configured.');
    return null;
  }

  const existing = await db.query('SELECT id, email, role FROM users WHERE email = $1', [email]);
  if (existing.rows.length > 0) {
    if (existing.rows[0].role !== 'admin') {
      await db.query("UPDATE users SET role = 'admin', updated_at = NOW() WHERE id = $1", [
        existing.rows[0].id,
      ]);
      logger.info('Promoted configured admin account', { email });
    }
    return existing.rows[0];
  }

  const id = crypto.randomUUID();
  const passwordHash = await bcrypt.hash(password, env.isTest ? 4 : 12);
  const res = await db.query(
    `INSERT INTO users (id, name, email, password_hash, role)
     VALUES ($1, $2, $3, $4, 'admin')
     RETURNING id, name, email, role, created_at`,
    [id, name, email, passwordHash]
  );

  logger.info('Seeded admin account', { email });
  return res.rows[0];
}

async function seedDemoMatch() {
  const existing = await db.query('SELECT id FROM matches WHERE id = $1', [DEMO_MATCH_ID]);
  if (existing.rows.length > 0) {
    return existing.rows[0];
  }

  await db.withTransaction(async (client) => {
    await client.query(
      `INSERT INTO matches (
         id, title, team_a, team_b, team_a_short, team_b_short,
         venue, format, overs_per_innings, status, current_innings_no,
         next_seq, is_demo, simulator_running
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'live', 1, 1, TRUE, FALSE)`,
      [
        DEMO_MATCH_ID,
        'India vs Australia — Live Demo',
        'India',
        'Australia',
        'IND',
        'AUS',
        'M. Chinnaswamy Stadium, Bengaluru',
        `T${env.demoMatchOvers}`,
        env.demoMatchOvers,
      ]
    );

    await client.query(
      `INSERT INTO innings (
         id, match_id, innings_no, batting_team, bowling_team,
         status, striker, non_striker, bowler
       ) VALUES ($1, $2, 1, $3, $4, 'in_progress', $5, $6, $7)`,
      [
        crypto.randomUUID(),
        DEMO_MATCH_ID,
        'India',
        'Australia',
        'V. Kohli',
        'R. Sharma',
        'P. Cummins',
      ]
    );
  });

  logger.info('Seeded demo match', { id: DEMO_MATCH_ID, overs: env.demoMatchOvers });
  return { id: DEMO_MATCH_ID };
}

async function seedAll() {
  await runMigrations();
  const admin = await seedAdmin();
  const demoMatch = await seedDemoMatch();
  return { admin, demoMatch };
}

if (require.main === module) {
  seedAll()
    .then(() => {
      console.log('Database seeding complete.');
      return db.closeDb();
    })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Seeding failed:', err);
      process.exit(1);
    });
}

module.exports = { seedAdmin, seedDemoMatch, seedAll, DEMO_MATCH_ID };
