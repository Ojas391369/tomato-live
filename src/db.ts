import { readFile } from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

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
}
