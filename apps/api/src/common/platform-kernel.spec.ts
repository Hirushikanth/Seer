import { BadRequestException, Body, Controller, Delete, Get, INestApplication, Patch, Post, Put } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { installPlatformKernel } from './install-platform-kernel.js';
import { CONTENT_SECURITY_POLICY } from './security-headers.js';
import { SeerError } from './errors/seer-error.js';

const ORIGIN = 'http://localhost:5173';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Controller('test')
class TestController {
  calls = 0;

  @Get('ok')
  ok(): { ok: boolean } {
    return { ok: true };
  }

  @Post('echo')
  echoPost(@Body() body: unknown): { body: unknown } {
    this.calls += 1;
    return { body };
  }

  @Put('echo')
  echoPut(@Body() body: unknown): { body: unknown } {
    this.calls += 1;
    return { body };
  }

  @Patch('echo')
  echoPatch(@Body() body: unknown): { body: unknown } {
    this.calls += 1;
    return { body };
  }

  @Delete('echo')
  echoDelete(): { deleted: boolean } {
    this.calls += 1;
    return { deleted: true };
  }

  @Get('validation')
  validation(): never {
    throw new SeerError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', {
      fields: [
        { path: 'amount', code: 'TOO_MANY_DECIMALS', message: 'LKR allows 2 decimal places.' },
      ],
    });
  }

  @Get('dberror')
  dbError(): never {
    throw Object.assign(new Error('SECRET_DB_TEXT user=alice'), { code: 'SE077' });
  }

  @Get('unmapped')
  unmapped(): never {
    throw Object.assign(new Error('SECRET_DB_TEXT_999'), { code: 'SE999' });
  }

  @Get('constraint')
  constraint(): never {
    throw Object.assign(new Error('SECRET_DB_TEXT_CONSTRAINT'), {
      code: '23505',
      constraint: 'users_username_lower_key',
    });
  }

  @Get('unknown')
  unknown(): never {
    throw new Error('SECRET_INTERNAL_STACK');
  }

  @Get('ratelimit')
  rateLimit(): never {
    throw SeerError.rateLimited(42);
  }

  @Get('http')
  http(): never {
    throw new BadRequestException('SECRET_HTTP_MESSAGE');
  }
}

async function createApp(cspReportOnly: boolean): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [TestController],
  }).compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  installPlatformKernel(app, { appOrigin: ORIGIN, cspReportOnly });
  await app.init();
  return app;
}

describe('platform kernel (Nest + supertest, no database)', () => {
  let app: INestApplication;
  let controller: TestController;

  beforeAll(async () => {
    app = await createApp(true);
    controller = app.get(TestController);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    controller.calls = 0;
  });

  describe('request ID and security headers', () => {
    it('sets X-Request-Id (UUID) and the exact report-only header set on success', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/test/ok');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
      expect(res.headers['x-request-id']).toMatch(UUID_REGEX);
      expect(res.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
      expect(res.headers['content-security-policy-report-only']).toBe(CONTENT_SECURITY_POLICY);
      expect(res.headers['content-security-policy']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['permissions-policy']).toBe(
        'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      );
      expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
      expect(res.headers['cross-origin-resource-policy']).toBe('same-origin');
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('generates a unique request ID per request', async () => {
      const first = await request(app.getHttpServer()).get('/api/v1/test/ok');
      const second = await request(app.getHttpServer()).get('/api/v1/test/ok');
      expect(first.headers['x-request-id']).not.toBe(second.headers['x-request-id']);
    });

    it('includes the same headers and matching requestId on errors and 404s', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Content-Type', 'application/json')
        .send({ a: 1 });
      expect(res.status).toBe(403);
      expect(res.headers['x-request-id']).toMatch(UUID_REGEX);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy-report-only']).toBe(CONTENT_SECURITY_POLICY);
      expect(res.body).toEqual({
        error: {
          code: 'ORIGIN_REJECTED',
          message: expect.any(String),
          requestId: res.headers['x-request-id'],
        },
      });

      const missing = await request(app.getHttpServer()).get('/api/v1/does-not-exist');
      expect(missing.status).toBe(404);
      expect(missing.headers['x-request-id']).toMatch(UUID_REGEX);
      expect(missing.headers['cache-control']).toBe('no-store');
      expect(missing.body).toEqual({
        error: {
          code: 'NOT_FOUND',
          message: expect.any(String),
          requestId: missing.headers['x-request-id'],
        },
      });
    });

    it('enforces the CSP header when cspReportOnly is false', async () => {
      const enforcedApp = await createApp(false);
      try {
        const res = await request(enforcedApp.getHttpServer()).get('/api/v1/test/ok');
        expect(res.status).toBe(200);
        expect(res.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
        expect(res.headers['content-security-policy-report-only']).toBeUndefined();
      } finally {
        await enforcedApp.close();
      }
    });
  });

  describe('Origin guard', () => {
    it.each([
      ['POST', '/api/v1/test/echo'],
      ['PUT', '/api/v1/test/echo'],
      ['PATCH', '/api/v1/test/echo'],
      ['DELETE', '/api/v1/test/echo'],
    ])('rejects %s without Origin with 403 ORIGIN_REJECTED before the controller', async (method, path) => {
      const agent = request(app.getHttpServer());
      const requestBuilder =
        method === 'POST'
          ? agent.post(path)
          : method === 'PUT'
            ? agent.put(path)
            : method === 'PATCH'
              ? agent.patch(path)
              : agent.delete(path);
      const res = await requestBuilder.set('Content-Type', 'application/json').send({ a: 1 });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ORIGIN_REJECTED');
      expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
      expect('fields' in res.body.error).toBe(false);
      expect(controller.calls).toBe(0);
    });

    it('rejects a foreign Origin and does not fall back to Referer', async () => {
      const foreign = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Origin', 'https://evil.example')
        .set('Content-Type', 'application/json')
        .send({ a: 1 });
      expect(foreign.status).toBe(403);
      expect(foreign.body.error.code).toBe('ORIGIN_REJECTED');

      const refererOnly = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Referer', `${ORIGIN}/some/page`)
        .set('Content-Type', 'application/json')
        .send({ a: 1 });
      expect(refererOnly.status).toBe(403);
      expect(refererOnly.body.error.code).toBe('ORIGIN_REJECTED');

      const trailingSlash = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Origin', `${ORIGIN}/`)
        .set('Content-Type', 'application/json')
        .send({ a: 1 });
      expect(trailingSlash.status).toBe(403);
      expect(controller.calls).toBe(0);
    });

    it('allows exact same-origin unsafe requests and any safe request', async () => {
      const accepted = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Origin', ORIGIN)
        .set('Content-Type', 'application/json')
        .send({ a: 1 });
      expect(accepted.status).toBe(201);
      expect(accepted.body).toEqual({ body: { a: 1 } });
      expect(controller.calls).toBe(1);

      const safeForeign = await request(app.getHttpServer())
        .get('/api/v1/test/ok')
        .set('Origin', 'https://evil.example');
      expect(safeForeign.status).toBe(200);
    });
  });

  describe('body limit and content type', () => {
    it('accepts a JSON body of exactly 32 KB', async () => {
      // {"data":""} is 11 bytes; 32757 fill bytes make the serialized JSON exactly 32768 bytes.
      const payload = { data: 'x'.repeat(32757) };
      expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBe(32768);
      const res = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Origin', ORIGIN)
        .send(payload);
      expect(res.status).toBe(201);
      expect((res.body.body as { data: string }).data).toHaveLength(32757);
    });

    it('rejects a JSON body one byte over 32 KB with 413 PAYLOAD_TOO_LARGE', async () => {
      const payload = { data: 'x'.repeat(32758) };
      expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBe(32769);
      const res = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Origin', ORIGIN)
        .send(payload);
      expect(res.status).toBe(413);
      expect(res.body).toEqual({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: expect.any(String),
          requestId: res.headers['x-request-id'],
        },
      });
      expect(controller.calls).toBe(0);
    });

    it('rejects a non-JSON content type on a body-bearing request with 415', async () => {
      const text = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Origin', ORIGIN)
        .set('Content-Type', 'text/plain')
        .send('hello');
      expect(text.status).toBe(415);
      expect(text.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
      expect(text.body.error.requestId).toBe(text.headers['x-request-id']);

      const form = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Origin', ORIGIN)
        .set('Content-Type', 'application/x-www-form-urlencoded')
        .send('a=1');
      expect(form.status).toBe(415);
      expect(form.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
      expect(controller.calls).toBe(0);
    });

    it('accepts application/json with a charset parameter and an empty JSON body', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Origin', ORIGIN)
        .set('Content-Type', 'application/json; charset=utf-8')
        .send({ ok: true });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ body: { ok: true } });

      const empty = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Origin', ORIGIN)
        .set('Content-Type', 'application/json')
        .send('');
      expect(empty.status).toBe(201);
      expect(empty.body).toEqual({ body: {} });
    });

    it('returns 400 MALFORMED_REQUEST for malformed JSON', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/test/echo')
        .set('Origin', ORIGIN)
        .set('Content-Type', 'application/json')
        .send('{"broken":');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('MALFORMED_REQUEST');
      expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
    });
  });

  describe('exception filter', () => {
    it('emits the exact envelope with fields for a SeerError', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/test/validation');
      expect(res.status).toBe(422);
      expect(res.body).toEqual({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Check the highlighted fields.',
          requestId: res.headers['x-request-id'],
          fields: [
            { path: 'amount', code: 'TOO_MANY_DECIMALS', message: 'LKR allows 2 decimal places.' },
          ],
        },
      });
    });

    it('omits fields when there are none', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/test/dberror');
      expect(res.status).toBe(422);
      expect(res.body).toEqual({
        error: {
          code: 'REFUND_BEFORE_PURCHASE',
          message: expect.any(String),
          requestId: res.headers['x-request-id'],
        },
      });
      expect('fields' in res.body.error).toBe(false);
      expect(JSON.stringify(res.body)).not.toContain('SECRET_DB_TEXT');
    });

    it('maps unlisted SE codes to 500 INTERNAL_ERROR without leaking database text', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/test/unmapped');
      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(res.body)).not.toContain('SECRET_DB_TEXT');
    });

    it('maps named unique constraints', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/test/constraint');
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('USERNAME_TAKEN');
      expect(JSON.stringify(res.body)).not.toContain('SECRET_DB_TEXT');
    });

    it('never leaks an unexpected exception message', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/test/unknown');
      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected error occurred.',
          requestId: res.headers['x-request-id'],
        },
      });
      expect(JSON.stringify(res.body)).not.toContain('SECRET_INTERNAL_STACK');
    });

    it('maps Nest HttpExceptions by status without echoing their message', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/test/http');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('MALFORMED_REQUEST');
      expect(JSON.stringify(res.body)).not.toContain('SECRET_HTTP_MESSAGE');
    });

    it('sets Retry-After and code RATE_LIMITED for 429 errors', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/test/ratelimit');
      expect(res.status).toBe(429);
      expect(res.headers['retry-after']).toBe('42');
      expect(res.body.error.code).toBe('RATE_LIMITED');
    });
  });
});
