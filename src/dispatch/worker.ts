import { Worker } from 'bullmq';
import { isIdle } from '../activity.js';
import { config } from '../config.js';
import { pool } from '../db.js';
import { removeStaleRiders } from '../riders/location.js';
import { dispatch, expireOffer } from './offers.js';
import { closeQueue, connection, enqueueDispatch } from './queue.js';

/** Safety net: recovers lost jobs and retries orders that found no free rider. */
export async function sweep() {
  await removeStaleRiders();
  const overdue = await pool.query(
    `SELECT id FROM offers WHERE status = 'PENDING' AND expires_at <= now() LIMIT 500`,
  );
  for (const row of overdue.rows) await expireOffer(row.id);
  // Oldest first, so a freed slot goes to the order that has waited longest
  const waiting = await pool.query(
    `SELECT id FROM orders o WHERE status = 'READY' AND rider_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id = o.id AND f.status = 'PENDING')
     ORDER BY ready_at LIMIT 500`,
  );
  for (const row of waiting.rows) await enqueueDispatch(row.id);
}

/** Starts the queue worker and sweeper. Returns a function that stops both. */
export function startWorker() {
  const worker = new Worker(
    config.queueName,
    async (job) => {
      if (job.name === 'dispatch') await dispatch(job.data.orderId);
      else await expireOffer(job.data.offerId);
    },
    { connection, concurrency: 10 },
  );
  worker.on('error', (error) => console.error('Worker:', error.message));
  worker.on('failed', (_job, error) => console.error('Job failed:', error.message));

  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (isIdle()) return; // no requests lately: let the database sleep
    running ??= sweep()
      .catch((error) => console.error('Sweeper:', error.message))
      .finally(() => (running = undefined));
  }, config.sweepSeconds * 1000);

  return async () => {
    clearInterval(timer);
    await running;
    await worker.close();
    await closeQueue();
  };
}
