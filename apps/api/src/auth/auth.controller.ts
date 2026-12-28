import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import {
  DEVICE_COOKIE_NAME,
  clearDeviceCookie,
  clearSessionCookie,
  serializeDeviceCookie,
  serializeSessionCookie,
} from '../common/index.js';
import { AuthService } from './auth.service.js';
import { DeviceResetService } from './device-reset.service.js';
import { ProfileDeletionService } from './profile-deletion.service.js';
import { SessionService } from './session.service.js';
import { DeviceAuthGuard, ReauthGuard, SessionGuard } from './session.guard.js';
import type {
  Deletion,
  Device,
  DeviceList,
  DeviceReset,
  RecoveryCodes,
  Reauth,
  Rotated,
  SessionList,
  SessionView,
  SigninResult,
  SignupResult,
} from './auth.types.js';
import {
  parseCookie,
  requestMeta,
  requireAuthContext,
  requireDeviceContext,
  type SessionHttpRequest,
} from './http.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('signup')
  @HttpCode(201)
  async signup(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<SignupResult> {
    const meta = requestMeta(req, res);
    const { result, sessionToken } = await this.auth.signup(body, meta);
    res.setHeader('Set-Cookie', serializeSessionCookie(sessionToken));
    return result;
  }

  @Post('signin')
  @HttpCode(200)
  async signin(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<SigninResult> {
    const meta = requestMeta(req, res);
    const { result, sessionToken } = await this.auth.signin(body, meta);
    res.setHeader('Set-Cookie', serializeSessionCookie(sessionToken));
    return result;
  }

  @Post('recovery')
  @HttpCode(200)
  async recovery(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<RecoveryCodes> {
    const meta = requestMeta(req, res);
    const result = await this.auth.recovery(body, meta);
    res.setHeader('Set-Cookie', [clearSessionCookie(), clearDeviceCookie()]);
    return result;
  }
}

@Controller('session')
export class SessionController {
  constructor(private readonly sessions: SessionService) {}

  @Get()
  @UseGuards(SessionGuard)
  getSession(
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<SessionView> {
    return this.sessions.getSessionView(requireAuthContext(req), requestMeta(req, res));
  }

  @Delete()
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async logout(
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    const auth = requireAuthContext(req);
    await this.sessions.logout(auth, requestMeta(req, res));
    res.setHeader('Set-Cookie', clearSessionCookie());
  }

  @Post('reauth')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async reauth(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Reauth> {
    const auth = requireAuthContext(req);
    const { result, sessionToken } = await this.sessions.reauth(
      auth,
      body,
      requestMeta(req, res),
    );
    res.setHeader('Set-Cookie', serializeSessionCookie(sessionToken));
    return result;
  }
}

@Controller('security')
export class SecurityController {
  constructor(private readonly sessions: SessionService) {}

  @Post('password')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async changePassword(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Rotated> {
    const auth = requireAuthContext(req);
    const { result, sessionToken } = await this.sessions.changePassword(
      auth,
      body,
      requestMeta(req, res),
    );
    res.setHeader('Set-Cookie', serializeSessionCookie(sessionToken));
    return result;
  }

  @Post('recovery-codes')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async regenerateRecoveryCodes(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<RecoveryCodes> {
    const auth = requireAuthContext(req);
    return this.sessions.regenerateRecoveryCodes(auth, body, requestMeta(req, res));
  }
}

@Controller('sessions')
export class SessionsController {
  constructor(private readonly sessions: SessionService) {}

  @Get()
  @UseGuards(SessionGuard)
  list(@Req() req: SessionHttpRequest): Promise<SessionList> {
    return this.sessions.listSessions(requireAuthContext(req));
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async revoke(
    @Param('id') id: string,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    const auth = requireAuthContext(req);
    const { clearedCurrent } = await this.sessions.revokeSession(
      auth,
      id,
      requestMeta(req, res),
    );
    if (clearedCurrent) res.setHeader('Set-Cookie', clearSessionCookie());
  }
}

@Controller('trusted-devices')
export class TrustedDevicesController {
  constructor(private readonly sessions: SessionService) {}

  @Get()
  @UseGuards(SessionGuard)
  list(@Req() req: SessionHttpRequest): Promise<DeviceList> {
    const deviceToken = parseCookie(req.headers.cookie, DEVICE_COOKIE_NAME);
    return this.sessions.listDevices(requireAuthContext(req), deviceToken);
  }

  @Post()
  @HttpCode(201)
  @UseGuards(SessionGuard, ReauthGuard)
  async create(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Device> {
    const auth = requireAuthContext(req);
    const { result, deviceToken } = await this.sessions.createDevice(
      auth,
      body,
      requestMeta(req, res),
    );
    res.setHeader('Set-Cookie', serializeDeviceCookie(deviceToken));
    return result;
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async revoke(
    @Param('id') id: string,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    const auth = requireAuthContext(req);
    const deviceToken = parseCookie(req.headers.cookie, DEVICE_COOKIE_NAME);
    const { clearedDeviceCookie } = await this.sessions.revokeDevice(
      auth,
      id,
      deviceToken,
      requestMeta(req, res),
    );
    if (clearedDeviceCookie) res.setHeader('Set-Cookie', clearDeviceCookie());
  }
}

// Trusted-device reset state machine (07-API-Contract.md sections 3 and 7 "Authentication"):
// POST /auth/device-reset, GET /auth/device-reset and POST /auth/device-reset/complete run
// under app_auth with DeviceAuthGuard (__Host-seer_device cookie; same-origin Origin is enforced
// by the platform middleware on unsafe methods; no session/CSRF involved). Completion clears
// both cookies because every session and trusted device is revoked.
@Controller('auth/device-reset')
export class DeviceResetsController {
  constructor(private readonly deviceResets: DeviceResetService) {}

  @Post()
  @HttpCode(202)
  @UseGuards(DeviceAuthGuard)
  requestReset(
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<DeviceReset> {
    return this.deviceResets.requestReset(requireDeviceContext(req), requestMeta(req, res));
  }

  @Get()
  @UseGuards(DeviceAuthGuard)
  getReset(
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<DeviceReset> {
    return this.deviceResets.getReset(requireDeviceContext(req), requestMeta(req, res));
  }

  @Post('complete')
  @HttpCode(200)
  @UseGuards(DeviceAuthGuard)
  async completeReset(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<RecoveryCodes> {
    const result = await this.deviceResets.completeReset(
      requireDeviceContext(req),
      body,
      requestMeta(req, res),
    );
    res.setHeader('Set-Cookie', [clearSessionCookie(), clearDeviceCookie()]);
    return result;
  }
}

// DELETE /device-reset (Session + reauth, app_auth): cancels a PENDING reset from a session
// created before the request that reauthenticated within the last 15 minutes.
@Controller('device-reset')
export class DeviceResetSessionController {
  constructor(private readonly deviceResets: DeviceResetService) {}

  @Delete()
  @HttpCode(204)
  @UseGuards(SessionGuard, ReauthGuard)
  async cancel(
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    await this.deviceResets.cancelWithSession(
      requireAuthContext(req),
      requestMeta(req, res),
    );
  }
}

// POST /profile/deletion (Session + reauth, app_auth): schedules deletion in 30 days, revokes
// every credential and clears both cookies. Not an idempotency-key endpoint: no idempotency
// guard/interceptor is attached, so any supplied Idempotency-Key header is ignored and success
// revokes the caller (a repeat request gets 401).
@Controller('profile')
export class ProfileDeletionController {
  constructor(private readonly deletion: ProfileDeletionService) {}

  @Post('deletion')
  @HttpCode(202)
  @UseGuards(SessionGuard, ReauthGuard)
  async requestDeletion(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Deletion> {
    const auth = requireAuthContext(req);
    const result = await this.deletion.requestDeletion(
      auth,
      body,
      requestMeta(req, res),
    );
    res.setHeader('Set-Cookie', [clearSessionCookie(), clearDeviceCookie()]);
    return result;
  }
}
