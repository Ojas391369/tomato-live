import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../errors.js';

export const sign = (secret: string, rawBody: Buffer | string, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex')}`;

/** Throws unless the header was made with our secret, from this exact body, in the last 5 minutes. */
export function verifySignature(secret: string, rawBody: Buffer, header: unknown) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec(typeof header === 'string' ? header : '');
  if (!match) throw new AppError(401, 'BAD_SIGNATURE', 'Missing or malformed signature');
  const [, t, received] = match;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
  if (!timingSafeEqual(expected, Buffer.from(received, 'hex'))) {
    throw new AppError(401, 'BAD_SIGNATURE', 'Signature does not match');
  }
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) {
    throw new AppError(400, 'STALE_SIGNATURE', 'Signature timestamp is too old or too new');
  }
}
