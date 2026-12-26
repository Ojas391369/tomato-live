function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Add it to your .env file.`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: need('DATABASE_URL'),
  redisUrl: need('REDIS_URL'),
  jwtSecret: need('JWT_SECRET'),
  adminEmail: process.env.ADMIN_EMAIL,
  adminPassword: process.env.ADMIN_PASSWORD,
  webhookSecret: need('PAYMENT_WEBHOOK_SECRET'),
  queueName: 'dispatch',
  offerSeconds: Number(process.env.OFFER_SECONDS ?? 30),
  sweepSeconds: Number(process.env.SWEEP_SECONDS ?? 3),
  radiusKm: Number(process.env.RADIUS_KM ?? 8),
  enableEval: process.env.ENABLE_EVAL === 'true',
};
