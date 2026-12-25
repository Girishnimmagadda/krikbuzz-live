process.env.NODE_ENV = 'test';
process.env.USE_PGLITE = 'true';
process.env.JWT_SECRET = 'test-secret-key-for-krikbuzz-live-unit-tests';
process.env.ADMIN_NAME = 'Test Admin';
process.env.ADMIN_EMAIL = 'admin@test.krikbuzz.live';
process.env.ADMIN_PASSWORD = 'AdminPassword123!';

const db = require('../src/db');
const { seedAll } = require('../src/db/seed');

async function resetAndSeed() {
  await seedAll();
}

async function teardown() {
  await db.closeDb();
}

module.exports = { resetAndSeed, teardown, db };
