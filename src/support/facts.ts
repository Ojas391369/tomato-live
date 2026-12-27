// Everything support may say comes from here. No names, emails, tokens or coordinates are returned.
import { pool } from '../db.js';
import { distanceKm } from '../geo.js';
import type { Status } from '../orders/model.js';
import { isOnline, riderPosition } from '../riders/location.js';
import { estimate } from '../tracking/eta.js';

export type DelayReason =
  | 'CANCELLED' | 'PAYMENT_PENDING' | 'NOT_LATE' | 'RESTAURANT_PREP'
  | 'RIDER_OFFLINE' | 'OFFERS_EXPIRED' | 'NO_RIDER_AVAILABLE' | 'RIDER_EN_ROUTE';

export async function orderFacts(orderId: string) {
  const order = (
    await pool.query(
      `SELECT o.*, u.lat, u.lng FROM orders o JOIN users u ON u.id = o.restaurant_id WHERE o.id = $1`,
      [orderId],
    )
  ).rows[0];
  const events = (
    await pool.query('SELECT type, at FROM order_events WHERE order_id = $1 ORDER BY id', [orderId])
  ).rows as { type: string; at: Date }[];

  const status = order.status as Status;
  const eta = await estimate(orderId);
  const online = order.rider_id ? await isOnline(order.rider_id) : null;
  const position = order.rider_id ? await riderPosition(order.rider_id) : null;
  const km = (lat: number | null, lng: number | null) =>
    position && lat != null && lng != null ? Math.round(distanceKm(position, { lat, lng }) * 10) / 10 : null;

  const finish = status === 'DELIVERED'
    ? events.find((e) => e.type === 'DELIVERED')!.at
    : new Date(eta?.eta ?? Date.now());
  const late = order.promised_at != null && status !== 'CANCELLED' && finish > order.promised_at;
  const slowKitchen =
    status === 'PLACED' || status === 'ACCEPTED' ||
    (order.ready_at && order.accepted_at && order.ready_at - order.accepted_at > order.prep_time_mins * 60_000);

  let reason: DelayReason = 'NOT_LATE';
  if (status === 'CANCELLED') reason = 'CANCELLED';
  else if (order.payment_status !== 'PAID') reason = 'PAYMENT_PENDING';
  else if (late) {
    if (slowKitchen) reason = 'RESTAURANT_PREP';
    else if (order.rider_id && status !== 'DELIVERED' && !online) reason = 'RIDER_OFFLINE';
    else if (!order.rider_id) {
      reason = events.some((e) => e.type === 'OFFER_EXPIRED') ? 'OFFERS_EXPIRED' : 'NO_RIDER_AVAILABLE';
    } else reason = 'RIDER_EN_ROUTE';
  }

  return {
    get_order: {
      status,
      payment_status: order.payment_status as string,
      total: Number(order.total),
      promised_at: order.promised_at,
      rider_assigned: Boolean(order.rider_id),
    },
    get_timeline: events.map((e) => ({ event: e.type, at: e.at })),
    get_rider_position: {
      assigned: Boolean(order.rider_id),
      online,
      km_to_restaurant: km(order.lat, order.lng),
      km_to_customer: km(order.drop_lat, order.drop_lng),
    },
    get_eta: { eta: eta?.eta ?? null, minutes: eta?.minutes ?? null, late, delay_reason: reason },
  };
}

export type Facts = Awaited<ReturnType<typeof orderFacts>>;

const STATE: Record<Status, string> = {
  PLACED: 'has been placed and is waiting for the restaurant',
  ACCEPTED: 'is being prepared',
  READY: 'is ready and waiting to be collected',
  PICKED_UP: 'is on the way to you',
  DELIVERED: 'has been delivered',
  CANCELLED: 'was cancelled',
};
const REASON: Record<DelayReason, string> = {
  CANCELLED: '',
  PAYMENT_PENDING: 'We are still waiting for your payment to succeed.',
  NOT_LATE: 'It is not running late.',
  RESTAURANT_PREP: 'It is late because the restaurant needs more time to prepare it.',
  RIDER_OFFLINE: 'It is late because we have lost contact with the rider.',
  OFFERS_EXPIRED: 'It is late because riders have not accepted it yet.',
  NO_RIDER_AVAILABLE: 'It is late because no rider is free right now.',
  RIDER_EN_ROUTE: 'It is late because the trip is taking longer than expected.',
};

export function templateAnswer(facts: Facts) {
  const { status } = facts.get_order;
  const { minutes, delay_reason } = facts.get_eta;
  const eta = minutes == null ? '' : ` Estimated delivery in about ${minutes} minutes.`;
  return `Your order ${STATE[status]} (status ${status}).${eta} ${REASON[delay_reason]}`.trim();
}

/** Rejects a model answer that claims a status other than the real one. */
export function isGrounded(answer: string, status: Status) {
  const others = Object.keys(STATE).filter((s) => s !== status);
  if (!answer.includes(status) || others.some((s) => new RegExp(`\\b${s}\\b`).test(answer))) return false;
  if (status !== 'DELIVERED' && /\b(has been|was|is|been) delivered\b/i.test(answer)) return false;
  if (!['PICKED_UP', 'DELIVERED'].includes(status) && /on (its|the) way|out for delivery|picked up/i.test(answer)) {
    return false;
  }
  return status === 'CANCELLED' || !/cancell?ed/i.test(answer);
}
