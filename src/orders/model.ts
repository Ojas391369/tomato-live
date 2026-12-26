import type pg from 'pg';

/** The order JSON that the API returns. */
export function toOrder(row: pg.QueryResultRow) {
  return {
    id: row.id as string,
    status: row.status as Status,
    total: Number(row.total),
    payment_status: row.payment_status as string,
    customer_id: row.customer_id as string,
    restaurant_id: row.restaurant_id as string,
    rider_id: row.rider_id as string | null,
    items: row.items,
    drop: row.drop_lat == null ? null : { lat: row.drop_lat, lng: row.drop_lng },
    prep_time_mins: row.prep_time_mins as number | null,
    promised_at: row.promised_at,
    refund_due: row.refund_due as boolean,
    created_at: row.created_at,
  };
}

export type Status = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';

export async function logEvent(db: pg.PoolClient, orderId: string, type: string, actorId: string | null = null) {
  await db.query('INSERT INTO order_events (order_id, type, actor_id) VALUES ($1, $2, $3)', [orderId, type, actorId]);
}
