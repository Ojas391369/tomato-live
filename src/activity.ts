// The sweeper stops querying the database after quiet minutes, so a free database can sleep.
import { config } from './config.js';

let last = Date.now();
export const touch = () => {
  last = Date.now();
};
export const isIdle = () => Date.now() - last > config.idleMs;
