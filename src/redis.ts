import { Redis } from 'ioredis';
import { config } from './config.js';

export const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 1 });
redis.on('error', (error) => console.error('Redis:', error.message));
