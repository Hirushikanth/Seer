import { Body, Controller, Get, Patch, Req, UseGuards } from '@nestjs/common';
import { requireAuthContext, type SessionHttpRequest } from '../auth/http.js';
import { SessionGuard } from '../auth/session.guard.js';
import { UsageLimitGuard } from '../usagelimits/usage-limit.guard.js';
import { SettingsService } from './settings.service.js';
import type { User } from './settings.types.js';

// GET/PATCH /settings (docs/planning/07-API-Contract.md section 7 "Settings, export and
// deletion" and OpenAPI /settings). SessionGuard resolves the session, enforces Origin (platform
// middleware), CSRF on PATCH and the 423 PROFILE_SUSPENDED rule for suspended/deleting profiles.
// UsageLimitGuard counts GET /settings as an authenticated read; PATCH /settings is not a
// financial write and is therefore not counted by the existing usage wiring (M2 decision 26).
// PATCH is not an idempotency-key endpoint; a supplied Idempotency-Key header is ignored.
@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @UseGuards(SessionGuard, UsageLimitGuard)
  get(@Req() req: SessionHttpRequest): Promise<User> {
    const auth = requireAuthContext(req);
    return this.settings.get(auth.user.id);
  }

  @Patch()
  @UseGuards(SessionGuard, UsageLimitGuard)
  update(@Body() body: unknown, @Req() req: SessionHttpRequest): Promise<User> {
    const auth = requireAuthContext(req);
    return this.settings.update(auth.user.id, body);
  }
}
