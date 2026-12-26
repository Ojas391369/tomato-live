import { createHash } from 'node:crypto';
import { tx } from '../db.js';
import { AppError } from '../errors.js';
import { logEvent, toOrder } from './model.js';

export interface NewOrder {
  restaurant_id: string;
  items?: { name?: string; qty?: number; price?: number }[];
  total?: number;
  drop?: { lat: number; lng: number };
}

const DEFAULT_TOTAL = 10000;

// Same content gives the same text, whatever order the keys arrive in
const stable = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(stable).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
          .join(',')}}`
      : JSON.stringify(value);

export async function createOrder(customerId: string, body: NewOrder, key: string) {
  const hash = createHash('sha256').update(stable(body)).digest('hex');

  return tx(async (db) => {
    // A parallel request with the same key waits here until the first one commits
    const claimed = await db.query(
      `INSERT INTO idempotency_keys (customer_id, key, request_hash) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [customerId, key, hash],
    );

    if (claimed.rowCount === 0) {
      const { rows } = await db.query(
        `SELECT k.request_hash, o.* FROM idempotency_keys k JOIN orders o ON o.id = k.order_id
         WHERE k.customer_id = $1 AND k.key = $2`,
        [customerId, key],
      );
      if (rows[0].request_hash !== hash) {
        throw new AppError(422, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different body');
      }
      return toOrder(rows[0]);
    }

    const restaurant = (
      await db.query(`SELECT lat, lng FROM users WHERE id = $1 AND role = 'restaurant'`, [body.restaurant_id])
    ).rows[0];
    if (!restaurant) throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');

    const itemsTotal = (body.items ?? []).reduce((sum, i) => sum + (i.price ?? 0) * (i.qty ?? 1), 0);
    const total = body.total ?? (itemsTotal || DEFAULT_TOTAL);
    // With no drop point, use one about 1 km north of the restaurant
    const drop = body.drop ?? (restaurant.lat == null ? null : { lat: restaurant.lat + 0.009, lng: restaurant.lng });

    const { rows } = await db.query(
      `INSERT INTO orders (customer_id, restaurant_id, items, total, drop_lat, drop_lng)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [customerId, body.restaurant_id, JSON.stringify(body.items ?? []), total, drop?.lat, drop?.lng],
    );
    await db.query('UPDATE idempotency_keys SET order_id = $3 WHERE customer_id = $1 AND key = $2', [
      customerId,
      key,
      rows[0].id,
    ]);
    await logEvent(db, rows[0].id, 'PLACED', customerId);
    return toOrder(rows[0]);
  });
}
