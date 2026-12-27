import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseDotenv } from 'dotenv';
import { z } from 'zod';

const DEFAULT_GROQ_MODEL = 'qwen/qwen3.8-27b';
const DEFAULT_GROQ_MODERATION_MODEL = 'openai/gpt-oss-safeguard-20b';

const PLACEHOLDER_KEY_PATTERNS = [
  /^your[-_]/i,
  /placeholder/i,
  /replace[-_]?me/i,
  /changeme/i,
  /^example/i,
  /dummy/i,
  /^todo/i,
  /^xxx+$/i,
  /^<.*>$/,
  /^(null|undefined|none|empty|invalid)$/i,
  /^test[-_]?groq[-_]?key$/i,
];

export type GroqKeyStatus = 'valid' | 'missing' | 'placeholder' | 'too_short';

export function validateGroqApiKey(rawKey?: string | null): {
  valid: boolean;
  status: GroqKeyStatus;
  sanitizedKey: string | null;
} {
  const trimmed = (rawKey ?? '').trim();
  if (!trimmed) {
    return { valid: false, status: 'missing', sanitizedKey: null };
  }
  if (PLACEHOLDER_KEY_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return { valid: false, status: 'placeholder', sanitizedKey: null };
  }
  if (trimmed.length < 20) {
    return { valid: false, status: 'too_short', sanitizedKey: null };
  }
  return { valid: true, status: 'valid', sanitizedKey: trimmed };
}

export function findMonorepoEnvPath(
  startDir = dirname(fileURLToPath(import.meta.url)),
): string | null {
  let current = resolve(startDir);
  const root = parse(current).root;

  while (true) {
    const candidateEnv = join(current, '.env');
    if (existsSync(candidateEnv)) {
      return candidateEnv;
    }

    const candidatePkg = join(current, 'package.json');
    if (existsSync(candidatePkg)) {
      try {
        const pkg = JSON.parse(readFileSync(candidatePkg, 'utf8')) as {
          workspaces?: unknown;
        };
        if (pkg.workspaces) {
          return existsSync(candidateEnv) ? candidateEnv : null;
        }
      } catch {
        // Ignore unreadable package.json and continue walking up.
      }
    }

    if (current === root) {
      return null;
    }
    current = dirname(current);
  }
}

export interface LoadRootEnvResult {
  loadedEnvFile: string | null;
  status: 'loaded' | 'not_found' | 'error';
  appliedKeysCount: number;
}

export function loadRootEnvironment(options?: {
  envPath?: string | null;
  targetEnv?: Record<string, string | undefined>;
}): LoadRootEnvResult {
  const targetEnv = options?.targetEnv ?? process.env;
  const resolvedPath =
    options?.envPath !== undefined ? options.envPath : findMonorepoEnvPath();

  if (!resolvedPath || !existsSync(resolvedPath)) {
    return {
      loadedEnvFile: null,
      status: 'not_found',
      appliedKeysCount: 0,
    };
  }

  try {
    const parsed = parseDotenv(readFileSync(resolvedPath, 'utf8'));
    let appliedKeysCount = 0;
    for (const [key, value] of Object.entries(parsed)) {
      // Never overwrite deployment or caller-supplied environment variables.
      if (targetEnv[key] === undefined) {
        targetEnv[key] = value;
        appliedKeysCount += 1;
      }
    }
    return {
      loadedEnvFile: resolvedPath,
      status: 'loaded',
      appliedKeysCount,
    };
  } catch {
    return {
      loadedEnvFile: resolvedPath,
      status: 'error',
      appliedKeysCount: 0,
    };
  }
}

const initialEnvLoad = loadRootEnvironment();

const environment = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(5001),
    CLIENT_URL: z.string().url().default('http://localhost:5173'),
    MONGODB_URI: z.string().optional(),
    JWT_SECRET: z.string().optional(),
    JWT_EXPIRES_IN: z.string().trim().min(1).default('1d'),
    BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
    ADMIN_EMAIL: z.string().optional(),
    ADMIN_PASSWORD: z.string().optional(),
    ADMIN_NAME: z.string().optional(),
    SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(50).max(30000).default(2500),
    SIMULATOR_LEASE_TTL_MS: z.coerce.number().int().min(200).max(120000).default(10000),
    SIMULATOR_LEASE_RENEW_INTERVAL_MS: z.coerce.number().int().min(50).max(60000).default(3000),
    SIMULATOR_FOLLOWER_RETRY_INTERVAL_MS: z.coerce.number().int().min(50).max(60000).default(2500),
    DEMO_MAX_OVERS: z.coerce.number().int().min(1).max(50).default(20),
    GROQ_API_KEY: z.string().optional(),
    GROQ_MODEL: z.string().trim().min(1).default(DEFAULT_GROQ_MODEL),
    GROQ_MODERATION_MODEL: z.string().optional(),
    GROQ_MODERATION_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(12000),
    GROQ_TIMEOUT_MS: z.coerce.number().int().min(500).max(15000).default(4000),
    AI_COMMENTARY_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
    AI_COMMENTARY_BATCH_SIZE: z.coerce.number().int().min(1).max(5).default(3),
    AI_COMMENTARY_BATCH_WINDOW_MS: z.coerce.number().int().min(0).max(15000).default(4000),
    AI_GLOBAL_CONCURRENCY: z.coerce.number().int().min(1).max(5).default(1),
    AI_MIN_INTERVAL_MS: z.coerce.number().int().min(0).max(30000).default(1500),
    AI_QUEUE_MAX_SIZE: z.coerce.number().int().min(1).max(200).default(25),
    GROQ_CIRCUIT_THRESHOLD: z.coerce.number().int().min(1).max(10).default(2),
    GROQ_CIRCUIT_COOLDOWN_MS: z.coerce.number().int().min(20).max(600000).default(60000),
    REDIS_URL: z.string().optional(),
    REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),
    REDIS_COMMAND_TIMEOUT_MS: z.coerce.number().int().min(200).max(15000).default(2000),
    REDIS_MAX_RECONNECT_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(10),
  })
  .parse(process.env);

export const config = environment;

export function getJwtSecret(): string {
  const secret = (process.env.JWT_SECRET ?? config.JWT_SECRET ?? '').trim();
  const minLength = config.NODE_ENV === 'production' ? 32 : 16;
  if (!secret || secret.length < minLength) {
    throw new Error(`JWT_SECRET must be configured with at least ${minLength} characters.`);
  }
  return secret;
}

export function getJwtExpiresIn(): string {
  const raw = (process.env.JWT_EXPIRES_IN ?? config.JWT_EXPIRES_IN).trim();
  return raw || '1d';
}

export function getBcryptRounds(): number {
  const raw = process.env.BCRYPT_ROUNDS;
  if (raw !== undefined) {
    const parsed = z.coerce.number().int().min(4).max(15).safeParse(raw);
    if (parsed.success) return parsed.data;
  }
  return config.BCRYPT_ROUNDS;
}

export function getSimulatorIntervalMs(): number {
  const raw = process.env.SIMULATOR_INTERVAL_MS;
  if (raw !== undefined) {
    const parsed = z.coerce.number().int().min(50).max(30000).safeParse(raw);
    if (parsed.success) return parsed.data;
  }
  return config.SIMULATOR_INTERVAL_MS;
}

export function getSimulatorLeaseConfig(): {
  leaseTtlMs: number;
  renewIntervalMs: number;
  followerRetryMs: number;
} {
  const num = (key: string, fallback: number, min: number, max: number) => {
    const raw = process.env[key];
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(parsed)));
  };

  const leaseTtlMs = num('SIMULATOR_LEASE_TTL_MS', config.SIMULATOR_LEASE_TTL_MS, 200, 120_000);
  const rawRenew = num(
    'SIMULATOR_LEASE_RENEW_INTERVAL_MS',
    config.SIMULATOR_LEASE_RENEW_INTERVAL_MS,
    50,
    60_000,
  );
  // Ensure renewal interval always leaves safety margin before TTL expiry.
  const renewIntervalMs = Math.min(rawRenew, Math.max(50, Math.floor(leaseTtlMs / 2)));
  const followerRetryMs = num(
    'SIMULATOR_FOLLOWER_RETRY_INTERVAL_MS',
    config.SIMULATOR_FOLLOWER_RETRY_INTERVAL_MS,
    50,
    60_000,
  );

  return { leaseTtlMs, renewIntervalMs, followerRetryMs };
}

export function getDemoMaxOvers(): number {
  const raw = process.env.DEMO_MAX_OVERS;
  if (raw !== undefined) {
    const parsed = z.coerce.number().int().min(1).max(50).safeParse(raw);
    if (parsed.success) return parsed.data;
  }
  return config.DEMO_MAX_OVERS;
}

export function getGroqConfig(): {
  apiKey: string | null;
  keyStatus: GroqKeyStatus;
  model: string;
  moderationModel: string;
  moderationTimeoutMs: number;
  timeoutMs: number;
  commentaryConcurrency: number;
} {
  const rawKey = process.env.GROQ_API_KEY;
  const keyValidation = validateGroqApiKey(rawKey);
  const rawModel = (process.env.GROQ_MODEL ?? DEFAULT_GROQ_MODEL).trim();
  const rawTimeout = process.env.GROQ_TIMEOUT_MS;
  const parsedTimeout = rawTimeout
    ? z.coerce.number().int().min(500).max(15000).safeParse(rawTimeout)
    : null;
  const rawConc = process.env.AI_COMMENTARY_CONCURRENCY;
  const parsedConc = rawConc
    ? z.coerce.number().int().min(1).max(10).safeParse(rawConc)
    : null;

  return {
    apiKey: keyValidation.sanitizedKey,
    keyStatus: keyValidation.status,
    model: rawModel || DEFAULT_GROQ_MODEL,
    moderationModel: process.env.GROQ_MODERATION_MODEL?.trim() || DEFAULT_GROQ_MODERATION_MODEL,
    moderationTimeoutMs: config.GROQ_MODERATION_TIMEOUT_MS,
    timeoutMs: parsedTimeout?.success ? parsedTimeout.data : config.GROQ_TIMEOUT_MS,
    commentaryConcurrency: parsedConc?.success
      ? parsedConc.data
      : config.AI_COMMENTARY_CONCURRENCY,
  };
}

export function getRedisConfig(): {
  url: string | null;
  connectTimeoutMs: number;
  commandTimeoutMs: number;
  maxReconnectAttempts: number;
} {
  const rawUrl = (process.env.REDIS_URL ?? '').trim();
  const num = (key: string, fallback: number, min: number, max: number) => {
    const raw = process.env[key];
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(parsed)));
  };

  return {
    url: rawUrl || null,
    connectTimeoutMs: num('REDIS_CONNECT_TIMEOUT_MS', config.REDIS_CONNECT_TIMEOUT_MS, 500, 30000),
    commandTimeoutMs: num('REDIS_COMMAND_TIMEOUT_MS', config.REDIS_COMMAND_TIMEOUT_MS, 200, 15000),
    maxReconnectAttempts: num(
      'REDIS_MAX_RECONNECT_ATTEMPTS',
      config.REDIS_MAX_RECONNECT_ATTEMPTS,
      1,
      50,
    ),
  };
}

export function getStartupEnvironmentDiagnostics(): {
  cwd: string;
  loadedEnvFile: string | null;
  envLoadStatus: 'loaded' | 'not_found' | 'error';
  groqConfigured: boolean;
  groqKeyStatus: GroqKeyStatus;
  groqModel: string;
  groqTimeoutMs: number;
  aiCommentaryConcurrency: number;
  redisConfigured: boolean;
} {
  const groq = getGroqConfig();
  const redis = getRedisConfig();
  return {
    cwd: process.cwd(),
    loadedEnvFile: initialEnvLoad.loadedEnvFile,
    envLoadStatus: initialEnvLoad.status,
    groqConfigured: Boolean(groq.apiKey),
    groqKeyStatus: groq.keyStatus,
    groqModel: groq.model,
    groqTimeoutMs: groq.timeoutMs,
    aiCommentaryConcurrency: groq.commentaryConcurrency,
    redisConfigured: Boolean(redis.url),
  };
}
