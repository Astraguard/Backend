import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  DATABASE_URL: z.string().url().or(z.string().startsWith('postgres://')),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  STELLAR_NETWORK: z.enum(['testnet', 'mainnet']).default('testnet'),
  HORIZON_URL: z.string().url(),
  SOROBAN_RPC_URL: z.string().url(),

  ORACLE_PUBLIC_KEY: z.string().optional().default(''),
  ORACLE_SECRET_KEY: z.string().optional().default(''),

  API_KEY_SALT: z.string().min(1),

  KYC_PROVIDER_API_KEY: z.string().optional().default(''),
  KYC_PROVIDER_BASE_URL: z.string().url().optional().or(z.literal('')).default(''),
  KYC_PROVIDER_WEBHOOK_SECRET: z.string().optional().default(''),
  KYC_PROVIDER_TEMPLATE_ID: z.string().optional().default(''),

  // astraguard-contracts deployment IDs (see that repo's deployments/ per network).
  // Left blank until contracts are deployed — oracle calls no-op with a warning until set.
  REGISTRY_ANCHOR_CONTRACT_ID: z.string().optional().default(''),
  INSURANCE_POOL_CONTRACT_ID: z.string().optional().default(''),

  EXCHANGE_ALERT_WEBHOOK_URL: z.string().url().optional().or(z.literal('')).default(''),

  // Comma-separated allowed origins for the dashboard/extension in production. In non-production
  // the dev server reflects any origin (see api/app.ts) so this is unused outside prod.
  CORS_ORIGINS: z.string().optional().default(''),

  // Controls Fastify's trustProxy option so req.ip resolves to the real client IP behind a
  // reverse proxy rather than the proxy socket address.
  //
  // Accepted values:
  //   (unset / empty)  → false  — no proxy trust; req.ip is the raw socket address
  //   "1"              → 1      — trust one upstream hop (most common: single Nginx/ALB layer)
  //   "2", "3", …      → N      — trust N upstream hops
  //   "loopback"       → "loopback"  — Fastify built-in alias (127.0.0.1, ::1)
  //   "10.0.0.0/8"     → CIDR string — trust a specific proxy subnet
  //
  // NEVER set to "true" / a wildcard in production — X-Forwarded-For becomes fully spoofable.
  TRUST_PROXY: z.string().optional().default(''),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Parse the raw TRUST_PROXY string into the value Fastify expects:
 *   ""          → false   (no proxy trust, default)
 *   "1"–"9…"   → number  (trust N upstream hops)
 *   any string  → string  (CIDR range or Fastify built-in alias like "loopback")
 */
function parseTrustProxy(raw: string): number | string | false {
  if (!raw) return false;
  const n = Number(raw);
  if (!Number.isNaN(n) && Number.isInteger(n) && n > 0) return n;
  return raw;
}

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    // eslint-disable-next-line no-console
    console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
    throw new Error('Invalid environment configuration');
  }
  return parsed.data;
}

export const env = loadEnv();

// Fail fast: a production deploy with no CORS_ORIGINS silently blocks every cross-origin
// request (dashboard, extension, partners) because @fastify/cors treats origin:[] as
// "deny all". Catch this at startup rather than at the first runtime CORS failure.
if (env.NODE_ENV === 'production' && !env.CORS_ORIGINS.trim()) {
  throw new Error(
    'CORS_ORIGINS must be set in production (comma-separated list of allowed origins). ' +
      'Example: CORS_ORIGINS=https://app.astraguard.io,https://extension.astraguard.io',
  );
}

export const config = {
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  port: env.PORT,
  logLevel: env.LOG_LEVEL,
  database: {
    url: env.DATABASE_URL,
  },
  redis: {
    url: env.REDIS_URL,
  },
  stellar: {
    network: env.STELLAR_NETWORK,
    horizonUrl: env.HORIZON_URL,
    sorobanRpcUrl: env.SOROBAN_RPC_URL,
  },
  oracle: {
    publicKey: env.ORACLE_PUBLIC_KEY,
    secretKey: env.ORACLE_SECRET_KEY,
  },
  auth: {
    apiKeySalt: env.API_KEY_SALT,
  },
  kyc: {
    providerApiKey: env.KYC_PROVIDER_API_KEY,
    providerBaseUrl: env.KYC_PROVIDER_BASE_URL,
    providerWebhookSecret: env.KYC_PROVIDER_WEBHOOK_SECRET,
    providerTemplateId: env.KYC_PROVIDER_TEMPLATE_ID,
  },
  contracts: {
    registryAnchorId: env.REGISTRY_ANCHOR_CONTRACT_ID,
    insurancePoolId: env.INSURANCE_POOL_CONTRACT_ID,
  },
  alerts: {
    exchangeWebhookUrl: env.EXCHANGE_ALERT_WEBHOOK_URL,
  },
  cors: {
    origins: env.CORS_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  },
  proxy: {
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
  },
} as const;
