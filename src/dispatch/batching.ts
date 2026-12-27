// Bonus: give a second order to a rider already heading the same way, and relax the limits in a surge.
import type pg from 'pg';
import { config } from '../config.js';
import { pool } from '../db.js';
import { distanceKm, type Point } from '../geo.js';
import { nearbyRiders, onlineRiders } from '../riders/location.js';

export async function surgeState() {
  const waiting = await pool.query(
    `SELECT count(*)::int AS n FROM orders o WHERE status = 'READY' AND rider_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id = o.id AND f.status = 'PENDING')`,
  );
  const online = await onlineRiders();
  const free = await pool.query(
    'SELECT coalesce(sum(capacity - load), 0)::int AS n FROM riders WHERE user_id = ANY($1::uuid[])',
    [online],
  );
  const state = { waiting_orders: waiting.rows[0].n, online_riders: online.length, free_slots: free.rows[0].n };
  return { ...state, surge: state.waiting_orders > state.free_slots };
}

/** Riders whose one not-yet-collected order shares this order's route. */
export async function batchRiders(db: pg.PoolClient, orderId: string, pickup: Point, drop: Point | null) {
  if (!config.batching || !drop) return new Set<string>();
  const close = await nearbyRiders(pickup, config.batchDetourKm);
  const { rows } = await db.query(
    `SELECT f.rider_id, u.lat, u.lng, o.drop_lat, o.drop_lng FROM offers f
     JOIN orders o ON o.id = f.order_id JOIN users u ON u.id = o.restaurant_id
     WHERE f.rider_id = ANY($1::uuid[]) AND f.status IN ('PENDING','ACCEPTED')
       AND o.status = 'READY' AND o.id <> $2 AND o.drop_lat IS NOT NULL`,
    [close, orderId],
  );
  if (!rows.length) return new Set<string>();
  const { surge } = await surgeState();
  const [pickupLimit, dropLimit] = surge ? [1, 3] : [0.5, 1.5]; // km
  return new Set<string>(
    rows
      .filter((r) => distanceKm(pickup, r) <= pickupLimit)
      .filter((r) => distanceKm(drop, { lat: r.drop_lat, lng: r.drop_lng }) <= dropLimit)
      .map((r) => r.rider_id),
  );
}
