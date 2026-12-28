import {
  ARGON2_DEFAULTS,
  ConfigError,
  LEGAL_VERSION_DEFAULTS,
  MIN_SECRET_BYTES,
  loadApiConfig,
} from './api-config.js';

const secret = (label: string): string => `${label}-${'x'.repeat(MIN_SECRET_BYTES)}`;

function validEnv(): Record<string, string> {
  return {
    APP_ORIGIN: 'http://localhost:5173',
    SESSION_SERVER_KEY: secret('session'),
    RECOVERY_PEPPER: secret('pepper'),
    RATE_LIMIT_HMAC_KEY: secret('rate-limit'),
  };
}

function captureIssues(env: Record<string, string>): readonly string[] {
  try {
    loadApiConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).issues;
  }
  throw new Error('expected loadApiConfig to throw');
}

describe('loadApiConfig', () => {
  it('returns typed config with defaults for optional values', () => {
    const env = validEnv();

    expect(loadApiConfig(env)).toEqual({
      appOrigin: 'http://localhost:5173',
      sessionServerKey: env.SESSION_SERVER_KEY,
      recoveryPepper: env.RECOVERY_PEPPER,
      rateLimitHmacKey: env.RATE_LIMIT_HMAC_KEY,
      argon2: {
        memoryKiB: ARGON2_DEFAULTS.memoryKiB,
        iterations: ARGON2_DEFAULTS.iterations,
        parallelism: ARGON2_DEFAULTS.parallelism,
        maxConcurrent: ARGON2_DEFAULTS.maxConcurrent,
        permitWaitMs: ARGON2_DEFAULTS.permitWaitMs,
      },
      port: 3000,
      termsVersion: LEGAL_VERSION_DEFAULTS.termsVersion,
      privacyNoticeVersion: LEGAL_VERSION_DEFAULTS.privacyNoticeVersion,
    });
  });

  it('defaults the legal versions to the draft markers and accepts overrides', () => {
    expect(loadApiConfig(validEnv()).termsVersion).toBe('0.1-draft');
    expect(loadApiConfig(validEnv()).privacyNoticeVersion).toBe('0.1-draft');

    const config = loadApiConfig({
      ...validEnv(),
      TERMS_VERSION: 'terms-2026-12-28',
      PRIVACY_NOTICE_VERSION: 'privacy-0.2',
    });
    expect(config.termsVersion).toBe('terms-2026-12-28');
    expect(config.privacyNoticeVersion).toBe('privacy-0.2');
  });

  it('rejects legal versions outside 1-32 characters', () => {
    const issues = captureIssues({
      ...validEnv(),
      TERMS_VERSION: 'x'.repeat(33),
      PRIVACY_NOTICE_VERSION: 'y'.repeat(33),
    });
    expect(issues).toHaveLength(2);
    expect(issues[0]).toContain('TERMS_VERSION must be between 1 and 32 characters');
    expect(issues[1]).toContain('PRIVACY_NOTICE_VERSION must be between 1 and 32 characters');
  });

  it('normalises APP_ORIGIN and parses overrides', () => {
    const config = loadApiConfig({
      ...validEnv(),
      APP_ORIGIN: 'https://seer.example.test/',
      ARGON2_MEMORY_KIB: '131072',
      ARGON2_ITERATIONS: '4',
      ARGON2_PARALLELISM: '2',
      ARGON2_MAX_CONCURRENT: '3',
      ARGON2_PERMIT_WAIT_MS: '250',
      PORT: '4100',
    });

    expect(config.appOrigin).toBe('https://seer.example.test');
    expect(config.argon2).toEqual({
      memoryKiB: 131072,
      iterations: 4,
      parallelism: 2,
      maxConcurrent: 3,
      permitWaitMs: 250,
    });
    expect(config.port).toBe(4100);
  });

  it('reports missing required variables together', () => {
    const issues = captureIssues({});

    expect(issues).toHaveLength(4);
    expect(issues.join('\n')).toContain('APP_ORIGIN is required');
    expect(issues.join('\n')).toContain('SESSION_SERVER_KEY is required');
    expect(issues.join('\n')).toContain('RECOVERY_PEPPER is required');
    expect(issues.join('\n')).toContain('RATE_LIMIT_HMAC_KEY is required');
  });

  it('rejects secrets shorter than 32 bytes', () => {
    const issues = captureIssues({
      ...validEnv(),
      SESSION_SERVER_KEY: 'x'.repeat(MIN_SECRET_BYTES - 1),
      RECOVERY_PEPPER: 'x'.repeat(8),
    });

    expect(issues).toHaveLength(2);
    expect(issues[0]).toContain('SESSION_SERVER_KEY must be at least 32 bytes (got 31)');
    expect(issues[1]).toContain('RECOVERY_PEPPER must be at least 32 bytes (got 8)');
  });

  it('rejects a non-origin APP_ORIGIN', () => {
    expect(captureIssues({ ...validEnv(), APP_ORIGIN: 'localhost:5173' })[0])
      .toContain('APP_ORIGIN must be an absolute http(s) URL');
    expect(captureIssues({ ...validEnv(), APP_ORIGIN: 'ftp://localhost:5173' })[0])
      .toContain('APP_ORIGIN must be an absolute http(s) URL');
    expect(captureIssues({ ...validEnv(), APP_ORIGIN: 'http://localhost:5173/api' })[0])
      .toContain('APP_ORIGIN must be an origin without path');
  });

  it('rejects invalid integer values instead of silently defaulting', () => {
    const issues = captureIssues({
      ...validEnv(),
      ARGON2_MEMORY_KIB: '64MiB',
      ARGON2_ITERATIONS: '0',
      ARGON2_PARALLELISM: '1.5',
      ARGON2_MAX_CONCURRENT: '-1',
      ARGON2_PERMIT_WAIT_MS: 'soon',
      PORT: '70000',
    });

    expect(issues).toHaveLength(6);
    expect(issues.join('\n')).toContain('ARGON2_MEMORY_KIB must be a non-negative integer');
    expect(issues.join('\n')).toContain('ARGON2_ITERATIONS must be an integer between 1 and 100');
    expect(issues.join('\n')).toContain('ARGON2_PARALLELISM must be a non-negative integer');
    expect(issues.join('\n')).toContain('ARGON2_MAX_CONCURRENT must be a non-negative integer');
    expect(issues.join('\n')).toContain('ARGON2_PERMIT_WAIT_MS must be a non-negative integer');
    expect(issues.join('\n')).toContain('PORT must be an integer between 1 and 65535');
  });
});
