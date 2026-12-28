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
  serializeSessionCookie,
} from '../common/index.js';
import { AuthService } from './auth.service.js';
import { SessionService } from './session.service.js';
import { SessionGuard } from './session.guard.js';
import type {
  DeviceList,
  RecoveryCodes,
  Reauth,
  Rotated,
  SessionList,
  SessionView,
  SigninResult,
  SignupResult,
} from './auth.types.js';
import { parseCookie, requestMeta, requireAuthContext, type SessionHttpRequest } from './http.js';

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
  getSession(@Req() req: SessionHttpRequest): SessionView {
    return this.sessions.getSessionView(requireAuthContext(req));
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
    return this.sessions.listDevices(requireAuthContext(req));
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
