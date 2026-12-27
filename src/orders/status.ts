import type pg from 'pg';
import { tx } from '../db.js';
import { enqueueDispatch } from '../dispatch/queue.js';
import { AppError } from '../errors.js';
import { travelMinutes } from '../geo.js';
import { publishOrder } from '../tracking/bus.js';
import type { Role } from '../users.js';
import { logEvent, toOrder, type Status } from './model.js';

// For each target status: the statuses it may come from, and who may make that move
const RULES: Partial<Record<Status, Partial<Record<Status, Role[]>>>> = {
  ACCEPTED: { PLACED: ['restaurant'] },
  READY: { ACCEPTED: ['restaurant'] },
  PICKED_UP: { READY: ['rider'] },
  DELIVERED: { PICKED_UP: ['rider'] },
  CANCELLED: {
    PLACED: ['customer', 'restaurant', 'admin'],
    ACCEPTED: ['restaurant', 'admin'],
    READY: ['admin'],
  },
};

export interface Actor {
  sub: string;
  role: Role;
}

export const isParty = (order: pg.QueryResultRow, actor: Actor) =>
  actor.role === 'admin' || [order.customer_id, order.restaurant_id, order.rider_id].includes(actor.sub);

const releaseSlot = (db: pg.PoolClient, riderId: string) =>
  db.query('UPDATE riders SET load = load - 1 WHERE user_id = $1', [riderId]);

export async function changeStatus(orderId: string, to: Status, actor: Actor, prepTimeMins = 15) {
  const changed = await tx(async (db) => {
    // The row lock makes parallel changes to one order happen one at a time
    const order = (await db.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
    if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    if (!isParty(order, actor)) throw new AppError(403, 'FORBIDDEN', 'This is not your order');

    const roles = RULES[to]?.[order.status as Status];
    if (!roles) {
      throw new AppError(409, 'ILLEGAL_TRANSITION', `Cannot change ${order.status} to ${to}`);
    }
    if (!roles.includes(actor.role)) throw new AppError(403, 'FORBIDDEN', 'Your role cannot make this change');

    if (to === 'ACCEPTED') {
      if (order.payment_status !== 'PAID') throw new AppError(409, 'UNPAID', 'Payment has not succeeded yet');
      const restaurant = (await db.query('SELECT lat, lng FROM users WHERE id = $1', [order.restaurant_id])).rows[0];
      const travel =
        restaurant.lat == null || order.drop_lat == null
          ? 10
          : travelMinutes(restaurant, { lat: order.drop_lat, lng: order.drop_lng });
      await db.query(
        `UPDATE orders SET accepted_at = now(), prep_time_mins = $2::int,
           promised_at = now() + make_interval(mins => $3::int) WHERE id = $1`,
        [orderId, prepTimeMins, Math.ceil(prepTimeMins + travel + 5)],
      );
    }
    if (to === 'READY') await db.query('UPDATE orders SET ready_at = now() WHERE id = $1', [orderId]);

    if (to === 'DELIVERED') await releaseSlot(db, order.rider_id);
    if (to === 'CANCELLED') {
      // Every live offer holds one slot, so free exactly one for each offer cancelled
      const offers = await db.query(
        `UPDATE offers SET status = 'CANCELLED'
         WHERE order_id = $1 AND status IN ('PENDING','ACCEPTED') RETURNING rider_id`,
        [orderId],
      );
      for (const offer of offers.rows) await releaseSlot(db, offer.rider_id);
      await db.query(`UPDATE orders SET refund_due = (payment_status = 'PAID') WHERE id = $1`, [orderId]);
    }

    const { rows } = await db.query('UPDATE orders SET status = $2 WHERE id = $1 RETURNING *', [orderId, to]);
    await logEvent(db, orderId, to, actor.sub);
    return toOrder(rows[0]);
  });

  // Dispatch runs in the worker, never inside this request. If queueing fails, the sweeper finds the order.
  if (to === 'READY') await enqueueDispatch(orderId).catch((error) => console.error('Queue:', error.message));
  publishOrder(changed);
  return changed;
}
