import { readFile } from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { config } from './config.js';
import { createUser, type Role } from './users.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });
// A hosted database closes idle connections when it sleeps. Without this handler that would crash the app.
pool.on('error', (error) => console.error('Database connection closed:', error.message));

export async function tx<T>(work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

/** Creates any missing tables and the admin user. Safe to run on every start. */
export async function migrate() {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  // The lock stops two processes creating tables at the same moment
  await pool.query(`SELECT pg_advisory_xact_lock(727274);\n${schema}`);
  if (config.adminEmail && config.adminPassword) {
    await pool.query(
      `INSERT INTO users (role, email, password_hash) VALUES ('admin', $1, $2)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash
       WHERE users.role = 'admin'`,
      [config.adminEmail.toLowerCase(), await bcrypt.hash(config.adminPassword, 10)],
    );
  }
  if (config.seedDemo) await seedDemoUsers();
}

/** Public test logins for reviewers (only when SEED_DEMO=true). The password is listed in the README. */
async function seedDemoUsers() {
  const passwordHash = await bcrypt.hash('demo-pass-123', 10);
  for (const role of ['customer', 'restaurant', 'rider', 'admin'] as Role[]) {
    const email = `${role}@demo.example.com`;
    if ((await pool.query('SELECT 1 FROM users WHERE email = $1', [email])).rowCount) continue;
    await tx((db) => createUser(db, { role, email, passwordHash, lat: 26.9124, lng: 75.7873 }));
  }
}
