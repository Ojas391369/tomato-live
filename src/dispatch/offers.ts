// Every function here locks the order row first, so offer, accept, expiry and cancel cannot overlap.
import { config } from '../config.js';
import { pool, tx } from '../db.js';
import { AppError } from '../errors.js';
import { logEvent, toOrder } from '../orders/model.js';
import { nearbyRiders } from '../riders/location.js';
import { publishOrder } from '../tracking/bus.js';
import { batchRiders } from './batching.js';
import { enqueueDispatch, scheduleExpiry } from './queue.js';

/** Offer a READY order to one rider. Safe to call any number of times, in parallel. */
export async function dispatch(orderId: string): Promise<string | null> {
  const offerId = await tx(async (db) => {
    const order = (
      await db.query(
        `SELECT o.status, o.rider_id, o.drop_lat, o.drop_lng, u.lat, u.lng FROM orders o JOIN users u ON u.id = o.restaurant_id
         WHERE o.id = $1 FOR UPDATE OF o`,
        [orderId],
      )
    ).rows[0];
    if (!order || order.status !== 'READY' || order.rider_id || order.lat == null) return null;
    const pending = await db.query(`SELECT 1 FROM offers WHERE order_id = $1 AND status = 'PENDING'`, [orderId]);
    if (pending.rowCount) return null;

    const nearby = await nearbyRiders(order, config.radiusKm);
    const { rows } = await db.query(
      `SELECT r.user_id, count(f.id)::int AS tries FROM riders r
       LEFT JOIN offers f ON f.rider_id = r.user_id AND f.order_id = $1
       WHERE r.user_id = ANY($2::uuid[]) AND r.load < r.capacity GROUP BY r.user_id`,
      [orderId, nearby],
    );
    const drop = order.drop_lat == null ? null : { lat: order.drop_lat, lng: order.drop_lng };
    const sameRoute = await batchRiders(db, orderId, order, drop);
    // Riders not yet asked come first, then those already going this way, then the nearest
    rows.sort(
      (a, b) =>
        a.tries - b.tries ||
        Number(sameRoute.has(b.user_id)) - Number(sameRoute.has(a.user_id)) ||
        nearby.indexOf(a.user_id) - nearby.indexOf(b.user_id),
    );

    for (const { user_id: riderId } of rows) {
      // Take a slot only if one is still free: this is what enforces capacity
      const slot = await db.query('UPDATE riders SET load = load + 1 WHERE user_id = $1 AND load < capacity', [riderId]);
      if (!slot.rowCount) continue;
      const offer = await db.query(
        `INSERT INTO offers (order_id, rider_id, expires_at)
         VALUES ($1, $2, clock_timestamp() + make_interval(secs => $3)) RETURNING id`,
        [orderId, riderId, config.offerSeconds],
      );
      await logEvent(db, orderId, 'OFFERED', riderId);
      return offer.rows[0].id as string;
    }
    return null; // nobody free: the sweeper tries again
  });

  if (offerId) await scheduleExpiry(offerId, config.offerSeconds * 1000 + 200);
  return offerId;
}

export async function expireOffer(offerId: string) {
  const orderId = await tx(async (db) => {
    const offer = (await db.query('SELECT order_id FROM offers WHERE id = $1', [offerId])).rows[0];
    if (!offer) return null;
    await db.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [offer.order_id]);
    const expired = await db.query(
      `UPDATE offers SET status = 'EXPIRED'
       WHERE id = $1 AND status = 'PENDING' AND expires_at <= clock_timestamp() RETURNING rider_id`,
      [offerId],
    );
    if (!expired.rowCount) return null;
    await db.query('UPDATE riders SET load = load - 1 WHERE user_id = $1', [expired.rows[0].rider_id]);
    await logEvent(db, offer.order_id, 'OFFER_EXPIRED', expired.rows[0].rider_id);
    return offer.order_id as string;
  });
  if (orderId) await enqueueDispatch(orderId);
}

export async function acceptOffer(riderId: string, offerId: string) {
  const accepted = await tx(async (db) => {
    const found = (
      await db.query('SELECT order_id FROM offers WHERE id = $1 AND rider_id = $2', [offerId, riderId])
    ).rows[0];
    if (!found) throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    const order = (await db.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [found.order_id])).rows[0];
    const offer = (await db.query('SELECT status FROM offers WHERE id = $1', [offerId])).rows[0];
    // A repeated accept by the winner succeeds again and changes nothing
    if (offer.status === 'ACCEPTED') return toOrder(order);

    const accepted = await db.query(
      `UPDATE offers SET status = 'ACCEPTED' WHERE id = $1 AND status = 'PENDING' AND expires_at > now()`,
      [offerId],
    );
    if (!accepted.rowCount) throw new AppError(409, 'OFFER_EXPIRED', 'This offer has expired or was withdrawn');
    if (order.status !== 'READY' || order.rider_id) {
      throw new AppError(409, 'ORDER_UNAVAILABLE', 'This order is no longer available');
    }
    const { rows } = await db.query('UPDATE orders SET rider_id = $2 WHERE id = $1 RETURNING *', [order.id, riderId]);
    await logEvent(db, order.id, 'ASSIGNED', riderId);
    return toOrder(rows[0]);
  });
  publishOrder(accepted);
  return accepted;
}

export async function pendingOffers(riderId: string) {
  const { rows } = await pool.query(
    `SELECT id AS offer_id, order_id FROM offers
     WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > now() ORDER BY expires_at`,
    [riderId],
  );
  return rows;
}
