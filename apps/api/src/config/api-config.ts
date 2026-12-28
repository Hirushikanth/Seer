import { loadRootEnvFile } from './load-root-env.js';

export const MIN_SECRET_BYTES = 32;

export const ARGON2_DEFAULTS = {
  memoryKiB: 65536,
  iterations: 3,
  parallelism: 1,
  maxConcurrent: 2,
  permitWaitMs: 100,
} as const;

export interface Argon2Config {
  readonly memoryKiB: number;
  readonly iterations: number;
  readonly parallelism: number;
  readonly maxConcurrent: number;
  readonly permitWaitMs: number;
}

// Current legal document versions served by GET /api/v1/meta/legal and required by
// POST /api/v1/auth/signup. The privacy notice draft carries "Version: 0.1 (draft, not
// published)" (docs/compliance/12-Privacy-Notice-Draft-v0.1.md); there is no published terms
// document yet, so both default to the same explicit draft marker until owner/legal review
// publishes them. Override with TERMS_VERSION / PRIVACY_NOTICE_VERSION (1-32 characters, the
// schema's users.terms_version / privacy_notice_version limit).
export const LEGAL_VERSION_DEFAULTS = {
  termsVersion: '0.1-draft',
  privacyNoticeVersion: '0.1-draft',
} as const;

export interface ApiConfig {
  readonly appOrigin: string;
  readonly sessionServerKey: string;
  readonly recoveryPepper: string;
  readonly rateLimitHmacKey: string;
  readonly argon2: Argon2Config;
  readonly port: number;
  readonly termsVersion: string;
  readonly privacyNoticeVersion: string;
}

export class ConfigError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid API configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

type Env = Readonly<Record<string, string | undefined>>;

function readSecret(env: Env, name: string, issues: string[]): string | undefined {
  const value = env[name];
  if (value === undefined || value === '') {
    issues.push(
      `${name} is required (at least ${MIN_SECRET_BYTES} bytes; generate with "openssl rand -base64 48")`,
    );
    return undefined;
  }
  const bytes = Buffer.byteLength(value, 'utf8');
  if (bytes < MIN_SECRET_BYTES) {
    issues.push(`${name} must be at least ${MIN_SECRET_BYTES} bytes (got ${bytes})`);
    return undefined;
  }
  return value;
}

function readAppOrigin(env: Env, issues: string[]): string | undefined {
  const raw = env.APP_ORIGIN?.trim();
  if (!raw) {
    issues.push('APP_ORIGIN is required (absolute http(s) origin, e.g. http://localhost:5173)');
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    issues.push(`APP_ORIGIN must be an absolute http(s) URL (got "${raw}")`);
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    issues.push(`APP_ORIGIN must be an absolute http(s) URL (got "${raw}")`);
    return undefined;
  }
  if (url.username !== '' || url.password !== '') {
    issues.push('APP_ORIGIN must not include credentials');
    return undefined;
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    issues.push(`APP_ORIGIN must be an origin without path, query or fragment (got "${raw}")`);
    return undefined;
  }
  return url.origin;
}

function readInt(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
  issues: string[],
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    issues.push(`${name} must be a non-negative integer (got "${raw}")`);
    return fallback;
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    issues.push(`${name} must be an integer between ${min} and ${max} (got "${raw}")`);
    return fallback;
  }
  return value;
}

// Validate a complete environment object and return typed configuration. Collects every problem
// so a misconfigured startup fails once with the full list of missing or invalid variables.
export function loadApiConfig(env: Env = process.env): ApiConfig {
  const issues: string[] = [];
  const appOrigin = readAppOrigin(env, issues);
  const sessionServerKey = readSecret(env, 'SESSION_SERVER_KEY', issues);
  const recoveryPepper = readSecret(env, 'RECOVERY_PEPPER', issues);
  const rateLimitHmacKey = readSecret(env, 'RATE_LIMIT_HMAC_KEY', issues);
  const argon2: Argon2Config = {
    memoryKiB: readInt(env, 'ARGON2_MEMORY_KIB', ARGON2_DEFAULTS.memoryKiB, 8, 4_194_304, issues),
    iterations: readInt(env, 'ARGON2_ITERATIONS', ARGON2_DEFAULTS.iterations, 1, 100, issues),
    parallelism: readInt(env, 'ARGON2_PARALLELISM', ARGON2_DEFAULTS.parallelism, 1, 1024, issues),
    maxConcurrent: readInt(env, 'ARGON2_MAX_CONCURRENT', ARGON2_DEFAULTS.maxConcurrent, 1, 1024, issues),
    permitWaitMs: readInt(env, 'ARGON2_PERMIT_WAIT_MS', ARGON2_DEFAULTS.permitWaitMs, 0, 60_000, issues),
  };
  const port = readInt(env, 'PORT', 3000, 1, 65_535, issues);
  const termsVersion = readVersion(
    env,
    'TERMS_VERSION',
    LEGAL_VERSION_DEFAULTS.termsVersion,
    issues,
  );
  const privacyNoticeVersion = readVersion(
    env,
    'PRIVACY_NOTICE_VERSION',
    LEGAL_VERSION_DEFAULTS.privacyNoticeVersion,
    issues,
  );

  if (
    issues.length > 0 ||
    appOrigin === undefined ||
    sessionServerKey === undefined ||
    recoveryPepper === undefined ||
    rateLimitHmacKey === undefined ||
    termsVersion === undefined ||
    privacyNoticeVersion === undefined
  ) {
    throw new ConfigError(issues.length > 0 ? issues : ['unknown configuration error']);
  }

  return {
    appOrigin,
    sessionServerKey,
    recoveryPepper,
    rateLimitHmacKey,
    argon2,
    port,
    termsVersion,
    privacyNoticeVersion,
  };
}

function readVersion(
  env: Env,
  name: string,
  fallback: string,
  issues: string[],
): string | undefined {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const length = [...raw].length;
  if (length < 1 || length > 32) {
    issues.push(`${name} must be between 1 and 32 characters (got ${length})`);
    return undefined;
  }
  return raw;
}

let cachedConfig: ApiConfig | undefined;

// Fail-fast startup accessor: loads the repository-root .env fallback once, validates the
// environment and caches the typed result. Call this from bootstrap/DI wiring.
export function getConfig(): ApiConfig {
  if (cachedConfig) return cachedConfig;
  loadRootEnvFile();
  cachedConfig = loadApiConfig(process.env);
  return cachedConfig;
}

export function resetConfigCacheForTests(): void {
  cachedConfig = undefined;
}
