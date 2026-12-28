import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { requestMeta, type SessionHttpRequest } from '../auth/http.js';
import { PrivacyService } from './privacy.service.js';
import type { PrivacyRequestAccepted } from './privacy.types.js';

// POST /privacy-requests (docs/planning/07-API-Contract.md sections 7 "System" and 7 "Privacy
// contact form"). Public route: no SessionGuard and no CSRF token (there is no session); the
// platform Origin middleware rejects missing/foreign Origin with 403 ORIGIN_REJECTED before the
// controller runs. Returns 202 { accepted: true } and never sets cookies or reveals an account.
@Controller('privacy-requests')
export class PrivacyController {
  constructor(private readonly privacy: PrivacyService) {}

  @Post()
  @HttpCode(202)
  submit(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<PrivacyRequestAccepted> {
    return this.privacy.submit(body, requestMeta(req, res));
  }
}
