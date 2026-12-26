import { Queue } from 'bullmq';
import { config } from '../config.js';

const url = new URL(config.redisUrl);
export const connection = {
  host: url.hostname,
  port: Number(url.port || 6379),
  username: url.username || undefined,
  password: url.password ? decodeURIComponent(url.password) : undefined,
  db: Number(url.pathname.slice(1) || 0),
  tls: url.protocol === 'rediss:' ? {} : undefined,
};

let queue: Queue | undefined;
const getQueue = () => (queue ??= new Queue(config.queueName, { connection }));
const cleanup = { removeOnComplete: true, removeOnFail: true };

export async function enqueueDispatch(orderId: string) {
  // While a job with this id is waiting, adding it again does nothing, so retries cannot pile up
  await getQueue().add('dispatch', { orderId }, { ...cleanup, jobId: `dispatch-${orderId}` });
}

export async function scheduleExpiry(offerId: string, delay: number) {
  await getQueue().add('expire', { offerId }, { ...cleanup, delay, jobId: `expire-${offerId}` });
}

export async function closeQueue() {
  await queue?.close();
  queue = undefined;
}
