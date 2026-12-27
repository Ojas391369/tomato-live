// Redis pub/sub, so live updates work even if the API and gateway run as separate processes.
import { Redis } from 'ioredis';
import { config } from '../config.js';
import { redis } from '../redis.js';

export const orderChannel = (id: string) => `order:${id}`;
export const riderChannel = (id: string) => `rider:${id}`;

export function publishOrder(order: { id: string; status: string; rider_id: string | null; payment_status: string }) {
  const { id, status, rider_id, payment_status } = order;
  redis
    .publish(orderChannel(id), JSON.stringify({ id, status, rider_id, payment_status }))
    .catch((error) => console.error('Publish:', error.message));
}

type Listener = (message: any) => void;
const listeners = new Map<string, Set<Listener>>();
let subscriber: Redis | undefined;

/** One shared Redis connection for all streams. Returns the unsubscribe function. */
export async function subscribe(channel: string, listener: Listener) {
  if (!subscriber) {
    subscriber = new Redis(config.redisUrl);
    subscriber.on('message', (name, text) => listeners.get(name)?.forEach((fn) => fn(JSON.parse(text))));
    subscriber.on('error', (error) => console.error('Redis subscriber:', error.message));
  }
  const set = listeners.get(channel) ?? new Set<Listener>();
  listeners.set(channel, set.add(listener));
  await subscriber.subscribe(channel);
  return () => {
    set.delete(listener);
    if (!set.size && listeners.get(channel) === set) {
      listeners.delete(channel);
      subscriber?.unsubscribe(channel).catch(() => {});
    }
  };
}

export function closeBus() {
  subscriber?.disconnect();
  subscriber = undefined;
  listeners.clear();
}
