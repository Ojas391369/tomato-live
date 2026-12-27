import { pool } from '../db.js';
import { distanceKm, travelMinutes, type Point } from '../geo.js';
import { riderPosition } from '../riders/location.js';

export interface Stop extends Point {
  type: 'pickup' | 'drop';
  order_id: string;
}

/** Greedy route: all pickups first, then all drops, always the nearest next. */
export function planRoute(start: Point, orders: any[]): Stop[] {
  const pickups: Stop[] = orders
    .filter((o) => o.status === 'READY' && o.lat != null)
    .map((o) => ({ type: 'pickup', order_id: o.id, lat: o.lat, lng: o.lng }));
  const drops: Stop[] = orders
    .filter((o) => o.drop_lat != null)
    .map((o) => ({ type: 'drop', order_id: o.id, lat: o.drop_lat, lng: o.drop_lng }));
  const route: Stop[] = [];
  let from = start;
  for (const group of [pickups, drops]) {
    while (group.length) {
      group.sort((a, b) => distanceKm(from, a) - distanceKm(from, b));
      const next = group.shift()!;
      route.push(next);
      from = next;
    }
  }
  return route;
}

export async function riderRoute(riderId: string) {
  const position = await riderPosition(riderId);
  if (!position) return [];
  const { rows } = await pool.query(
    `SELECT o.id, o.status, o.drop_lat, o.drop_lng, u.lat, u.lng FROM orders o
     JOIN users u ON u.id = o.restaurant_id
     WHERE o.rider_id = $1 AND o.status IN ('READY','PICKED_UP')`,
    [riderId],
  );
  return planRoute(position, rows);
}

export async function estimate(orderId: string): Promise<{ eta: string; minutes: number } | null> {
  const { rows } = await pool.query(
    `SELECT o.*, u.lat, u.lng FROM orders o JOIN users u ON u.id = o.restaurant_id WHERE o.id = $1`,
    [orderId],
  );
  const order = rows[0];
  if (!order || ['DELIVERED', 'CANCELLED'].includes(order.status)) return null;
  if (order.lat == null || order.drop_lat == null) return null;

  const prep = order.prep_time_mins ?? 15;
  let prepLeft = order.status === 'PLACED' ? prep : 0;
  if (order.status === 'ACCEPTED') prepLeft = Math.max(0, prep - (Date.now() - order.accepted_at.getTime()) / 60_000);

  let minutes = prepLeft + travelMinutes(order, { lat: order.drop_lat, lng: order.drop_lng });
  const position = order.rider_id ? await riderPosition(order.rider_id) : null;
  if (position) {
    // Follow the rider's route up to this order's drop, including other stops on the way
    let from: Point = position;
    minutes = 0;
    for (const stop of await riderRoute(order.rider_id)) {
      minutes += travelMinutes(from, stop);
      from = stop;
      if (stop.type === 'drop' && stop.order_id === orderId) break;
    }
  }
  return { eta: new Date(Date.now() + minutes * 60_000).toISOString(), minutes: Math.ceil(minutes) };
}
