import type { Point } from '../geo.js';
import { redis } from '../redis.js';
import { riderChannel } from '../tracking/bus.js';

const GEO = 'riders:geo'; // latest position of each rider
const SEEN = 'riders:seen'; // time of each rider's last ping
export const OFFLINE_MS = 60_000;

/** One round trip and no database write, so this stays cheap at high ping rates. */
export async function savePing(riderId: string, { lat, lng }: Point) {
  await redis
    .multi()
    .geoadd(GEO, lng, lat, riderId)
    .zadd(SEEN, Date.now(), riderId)
    .publish(riderChannel(riderId), JSON.stringify({ lat, lng, at: new Date().toISOString() }))
    .exec();
}

export async function riderPosition(riderId: string): Promise<Point | null> {
  const [found] = await redis.geopos(GEO, riderId);
  return found ? { lat: Number(found[1]), lng: Number(found[0]) } : null;
}

export const onlineRiders = () => redis.zrangebyscore(SEEN, Date.now() - OFFLINE_MS, '+inf');

export async function isOnline(riderId: string) {
  return Number(await redis.zscore(SEEN, riderId)) >= Date.now() - OFFLINE_MS;
}

/** Online riders within the radius, nearest first. */
export async function nearbyRiders({ lat, lng }: Point, radiusKm: number): Promise<string[]> {
  const ids = (await redis.geosearch(
    GEO, 'FROMLONLAT', lng, lat, 'BYRADIUS', radiusKm, 'km', 'ASC', 'COUNT', 500,
  )) as string[];
  if (!ids.length) return [];
  const seen = await redis.zmscore(SEEN, ...ids);
  const cutoff = Date.now() - OFFLINE_MS;
  return ids.filter((_, i) => Number(seen[i]) >= cutoff);
}

// A script runs atomically, so a rider who pings during the cleanup is not removed
const REMOVE_STALE = `
local stale = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 1000)
if #stale > 0 then
  redis.call('ZREM', KEYS[1], unpack(stale))
  redis.call('ZREM', KEYS[2], unpack(stale))
end
return #stale`;

export async function removeStaleRiders() {
  await redis.eval(REMOVE_STALE, 2, SEEN, GEO, Date.now() - OFFLINE_MS);
}
