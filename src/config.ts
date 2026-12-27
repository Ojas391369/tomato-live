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
  batching: process.env.BATCHING !== 'false',
  batchDetourKm: 2,
  authLimit: Number(process.env.AUTH_RATE_LIMIT ?? 20),
  orderLimit: Number(process.env.ORDER_RATE_LIMIT ?? 600),
  supportLimit: Number(process.env.SUPPORT_RATE_LIMIT ?? 30),
  trustProxy: Number(process.env.TRUST_PROXY ?? 0),
  llm: {
    baseUrl: process.env.LLM_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai/',
    apiKey: process.env.LLM_API_KEY === 'add-later' ? '' : (process.env.LLM_API_KEY ?? ''),
    model: process.env.LLM_MODEL ?? 'gemini-3.5-flash-lite',
  },
  seedDemo: process.env.SEED_DEMO === 'true',
  logLevel: process.env.LOG_LEVEL ?? 'info',
  idleMs: Number(process.env.IDLE_MS ?? 600_000),
  enableEval: process.env.ENABLE_EVAL === 'true',
};
