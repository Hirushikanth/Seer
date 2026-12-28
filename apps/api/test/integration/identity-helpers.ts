import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Server } from 'node:http';
import { AppModule } from '../../src/app.module.js';
import { installPlatformKernel } from '../../src/common/index.js';
import { AppConfig, type ApiConfig } from '../../src/config/index.js';
import { requireEnv, uniqueSuffix, withOwnerClient } from './helpers.js';

export const TEST_APP_ORIGIN = 'http://localhost:5173';
export const STRONG_PASSWORD = 'quiet river lantern meadow 4821';

export interface TestIdentityApp {
  app: INestApplication;
  server: Server;
  config: ApiConfig;
  close: () => Promise<void>;
}

export function integrationApiConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    appOrigin: TEST_APP_ORIGIN,
    sessionServerKey: 'integration-session-server-key-at-least-32-bytes',
    recoveryPepper: 'integration-recovery-pepper-at-least-32-bytes!!',
    rateLimitHmacKey: 'integration-rate-limit-hmac-key-at-least-32!!',
    argon2: {
      memoryKiB: 8192,
      iterations: 2,
      parallelism: 1,
      maxConcurrent: 2,
      permitWaitMs: 100,
    },
    port: 3999,
    termsVersion: 'terms-it-1',
    privacyNoticeVersion: 'privacy-it-1',
    ...overrides,
  };
}

let databaseEnvPrepared = false;

export function prepareDatabaseEnv(): void {
  if (databaseEnvPrepared) return;
  databaseEnvPrepared = true;
  process.env['APP_USER_DATABASE_URL'] = requireEnv('SEER_TEST_DB_APP_USER_URL');
  process.env['APP_AUTH_DATABASE_URL'] = requireEnv('SEER_TEST_DB_APP_AUTH_URL');
  process.env['LIFECYCLE_WORKER_DATABASE_URL'] = requireEnv('SEER_TEST_DB_LIFECYCLE_WORKER_URL');
  process.env['ERASER_DATABASE_URL'] = requireEnv('SEER_TEST_DB_ERASER_URL');
  process.env['AUDIT_MAINTENANCE_DATABASE_URL'] = requireEnv(
    'SEER_TEST_DB_AUDIT_MAINTENANCE_URL',
  );
}

export async function createIdentityTestApp(
  config: ApiConfig = integrationApiConfig(),
): Promise<TestIdentityApp> {
  prepareDatabaseEnv();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(AppConfig)
    .useValue({ get: () => config })
    .compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  installPlatformKernel(app, { appOrigin: config.appOrigin });
  await app.init();
  const server = app.getHttpServer() as Server;
  return {
    app,
    server,
    config,
    close: async () => {
      await app.close();
    },
  };
}

export async function resetIdentityTestState(): Promise<void> {
  await withOwnerClient(async (client) => {
    await client.query('DELETE FROM auth_rate_limits');
    await client.query('DELETE FROM sign_in_attempt_buckets');
    await client.query('DELETE FROM recovery_code_attempts');
  });
}

export function getSetCookies(response: request.Response): string[] {
  const header = response.headers['set-cookie'] as string | string[] | undefined;
  if (header === undefined) return [];
  return Array.isArray(header) ? header : [header];
}

export function findSetCookie(response: request.Response, name: string): string | undefined {
  return getSetCookies(response).find((value) => value.startsWith(`${name}=`));
}

export function cookieValue(setCookie: string): string {
  const first = setCookie.split(';', 1)[0] ?? '';
  const separator = first.indexOf('=');
  return separator >= 0 ? first.slice(separator + 1) : '';
}

export interface SignedUpUser {
  username: string;
  password: string;
  userId: string;
  token: string;
  cookie: string;
  csrf: string;
  recoveryCodes: string[];
  response: request.Response;
}

export async function signupUser(
  server: Server,
  config: ApiConfig,
  overrides: Record<string, unknown> = {},
): Promise<SignedUpUser> {
  const username = (overrides['username'] as string | undefined) ?? `User_${uniqueSuffix()}`;
  const password = (overrides['password'] as string | undefined) ?? STRONG_PASSWORD;
  const response = await request(server)
    .post('/api/v1/auth/signup')
    .set('Origin', config.appOrigin)
    .send({
      username,
      password,
      adultConfirmed: true,
      termsVersion: config.termsVersion,
      privacyNoticeVersion: config.privacyNoticeVersion,
      ...overrides,
    });
  if (response.status !== 201) {
    throw new Error(
      `signup failed: status=${String(response.status)} code=${String(
        (response.body as { error?: { code?: string } }).error?.code,
      )}`,
    );
  }
  const setCookie = findSetCookie(response, '__Host-seer_session');
  if (setCookie === undefined) throw new Error('signup did not set the session cookie');
  const token = cookieValue(setCookie);
  const body = response.body as {
    user: { id: string };
    csrfToken: string;
    recoveryCodes: string[];
  };
  return {
    username,
    password,
    userId: body.user.id,
    token,
    cookie: `__Host-seer_session=${token}`,
    csrf: body.csrfToken,
    recoveryCodes: body.recoveryCodes,
    response,
  };
}

export async function signin(
  server: Server,
  config: ApiConfig,
  username: string,
  password: string,
): Promise<request.Response> {
  return request(server)
    .post('/api/v1/auth/signin')
    .set('Origin', config.appOrigin)
    .send({ username, password });
}
