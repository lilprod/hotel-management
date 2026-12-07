import {
  decodeDataKey,
  DEV_FALLBACK_DATA_KEY,
  parseOldKeys,
  type DataKey,
} from './lib/crypto/data-cipher.js';
import { z } from 'zod';

const csv = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(',')
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean),
  );

const bool = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

/** Environment schema. Every variable the server reads is declared and validated here. */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'http', 'debug', 'silly']).default('info'),
  /** Express `trust proxy` (Traefik in front): number of hops, 0 disables. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),

  DATABASE_URL: z.string().url(),
  DATABASE_URL_ADMIN: z.string().url(),
  REDIS_URL: z.string().url(),

  /** HS256 secret of access tokens (>= 32 chars). */
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ISSUER: z.string().default('hm'),

  /**
   * Data encryption key (doc 05 §5): 32 random bytes in base64 (`openssl rand -base64 32`).
   * Required in staging / production, must differ from the JWT secret.
   */
  DATA_ENCRYPTION_KEY: z.string().trim().optional(),
  /** Version id of DATA_ENCRYPTION_KEY, stored with every ciphertext (`v{id}:…`). */
  DATA_ENCRYPTION_KEY_ID: z.coerce.number().int().min(1).max(999_999).default(1),
  /** Older keys kept for decryption during a rotation: `<id>:<base64>,<id>:<base64>`. */
  DATA_ENCRYPTION_OLD_KEYS: z.string().default(''),
  /**
   * Accept the pre-FIX-8a ciphertexts (key derived from the JWT secret) until the re-encryption
   * job has run; set to false afterwards.
   */
  DATA_ENCRYPTION_LEGACY_JWT: z
    .enum(['true', 'false', '1', '0'])
    .default('true')
    .transform((v) => v === 'true' || v === '1'),

  /** Antivirus adapter (doc 05 §6): `clamav` (clamd INSTREAM), `none` (dev only), `fake` (tests). */
  VIRUS_SCANNER: z.enum(['clamav', 'none', 'fake']).default('none'),
  CLAMAV_HOST: z.string().default('localhost'),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  CLAMAV_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),

  /** Captcha of the public forms (doc 05 §1): `none` (dev), `turnstile` or `hcaptcha`. */
  CAPTCHA_PROVIDER: z.enum(['none', 'turnstile', 'hcaptcha']).default('none'),
  /** Public site key given to the widget. */
  CAPTCHA_SITE_KEY: z.string().trim().optional(),
  /** Server secret of `siteverify` (never sent to a client). */
  CAPTCHA_SECRET_KEY: z.string().trim().optional(),
  JWT_AUDIENCE: z.string().default('hm-api'),

  /** Hosts of the Super Admin app/API (no tenant), comma-separated. */
  ADMIN_HOSTS: csv,
  /** Platform hosts without a tenant (marketing, signup, API root), comma-separated. */
  PLATFORM_HOSTS: csv,
  /** Base domain of tenant sub-domains (`{slug}.{APP_BASE_DOMAIN}`); defaults to the first platform host. */
  APP_BASE_DOMAIN: z.string().trim().toLowerCase().optional(),
  /** Scheme of the links sent to users (`https` in production). */
  APP_URL_SCHEME: z.enum(['http', 'https']).default('https'),
  /** Extra CORS origins (platform front-ends), e.g. https://admin.example.com. */
  CORS_ORIGINS: csv,

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),

  TENANT_CACHE_TTL_S: z.coerce.number().int().positive().default(300),
  SUBSCRIPTION_CACHE_TTL_S: z.coerce.number().int().positive().default(60),
  ENTITLEMENTS_CACHE_TTL_S: z.coerce.number().int().positive().default(600),
  PERMISSIONS_CACHE_TTL_S: z.coerce.number().int().positive().default(900),

  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('hm-files'),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool,

  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('Hotel Management <no-reply@localhost>'),
  GOTENBERG_URL: z.string().url().default('http://localhost:3001'),

  /** Outbox relay: repeat interval (ms) and batch size. */
  OUTBOX_POLL_MS: z.coerce.number().int().positive().default(2_000),
  OUTBOX_BATCH: z.coerce.number().int().positive().max(1000).default(100),
});

export type Config = z.infer<typeof envSchema> & {
  isProduction: boolean;
  /** Decoded data keys (current + previous), validated at start-up. */
  dataKeys: { current: DataKey; previous: DataKey[]; devFallback: boolean };
};

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/** Parses and validates the environment. Throws ConfigError listing every invalid variable. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new ConfigError(`Invalid environment:\n${lines.join('\n')}`);
  }
  const data = parsed.data;
  const strict = data.NODE_ENV === 'production' || data.NODE_ENV === 'staging';
  const problems: string[] = [];
  let current: DataKey = { id: data.DATA_ENCRYPTION_KEY_ID, key: DEV_FALLBACK_DATA_KEY };
  let previous: DataKey[] = [];
  const devFallback = !data.DATA_ENCRYPTION_KEY;
  try {
    if (data.DATA_ENCRYPTION_KEY) {
      if (data.DATA_ENCRYPTION_KEY === data.JWT_ACCESS_SECRET)
        problems.push('DATA_ENCRYPTION_KEY: must differ from JWT_ACCESS_SECRET');
      const key = decodeDataKey(data.DATA_ENCRYPTION_KEY, 'DATA_ENCRYPTION_KEY');
      if (key.equals(Buffer.from(data.JWT_ACCESS_SECRET, 'utf8').subarray(0, 32)))
        problems.push('DATA_ENCRYPTION_KEY: must differ from JWT_ACCESS_SECRET');
      current = { id: data.DATA_ENCRYPTION_KEY_ID, key };
    } else if (strict) {
      problems.push(`DATA_ENCRYPTION_KEY: required in ${data.NODE_ENV}`);
    }
    previous = parseOldKeys(data.DATA_ENCRYPTION_OLD_KEYS);
    if (previous.some((k) => k.id === current.id))
      problems.push('DATA_ENCRYPTION_OLD_KEYS: must not reuse DATA_ENCRYPTION_KEY_ID');
  } catch (e) {
    problems.push((e as Error).message);
  }
  if (data.CAPTCHA_PROVIDER !== 'none' && (!data.CAPTCHA_SITE_KEY || !data.CAPTCHA_SECRET_KEY))
    problems.push('CAPTCHA_SITE_KEY / CAPTCHA_SECRET_KEY: required with CAPTCHA_PROVIDER');
  if (strict && data.VIRUS_SCANNER !== 'clamav')
    problems.push(`VIRUS_SCANNER: must be clamav in ${data.NODE_ENV}`);
  if (problems.length)
    throw new ConfigError(`Invalid environment:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  return {
    ...data,
    isProduction: data.NODE_ENV === 'production',
    dataKeys: { current, previous, devFallback },
  };
}
