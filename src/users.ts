import type pg from 'pg';

export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';

interface NewUser {
  role: Role;
  email?: string;
  passwordHash?: string;
  lat?: number;
  lng?: number;
  capacity?: number;
}

export async function createUser(db: pg.PoolClient, user: NewUser): Promise<string> {
  const { rows } = await db.query(
    'INSERT INTO users (role, email, password_hash, lat, lng) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [user.role, user.email, user.passwordHash, user.lat, user.lng],
  );
  if (user.role === 'rider') {
    await db.query('INSERT INTO riders (user_id, capacity) VALUES ($1, $2)', [rows[0].id, user.capacity ?? 2]);
  }
  return rows[0].id;
}
