import { Body, Controller, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { SessionGuard } from '../auth/session.guard.js';
import { requestMeta, requireAuthContext, type SessionHttpRequest } from '../auth/http.js';
import { ExportService } from './export.service.js';

// POST /profile/export (docs/planning/07-API-Contract.md sections 7 "Profile" and "Settings,
// export and deletion"). SessionGuard resolves the session cookie under app_auth, enforces the
// CSRF token on this unsafe method and the 423 PROFILE_SUSPENDED rule; the platform middleware
// enforces same-origin Origin before the controller. Export is not a starred operation, so no
// Idempotency-Key is required. The response is a 200 file (JSON document or ZIP of CSVs) with
// Content-Disposition: attachment and Cache-Control: no-store; the global security-headers
// middleware already sets no-store on every response, and it is set explicitly here as well.
@Controller('profile')
export class ExportController {
  constructor(private readonly exports: ExportService) {}

  @Post('export')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async exportData(
    @Body() body: unknown,
    @Req() req: SessionHttpRequest,
    @Res() res: ServerResponse,
  ): Promise<void> {
    const auth = requireAuthContext(req);
    const meta = requestMeta(req, res);
    const file = await this.exports.exportData(auth.user.id, meta, body);
    res.statusCode = 200;
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', String(file.body.length));
    res.end(file.body);
  }
}
