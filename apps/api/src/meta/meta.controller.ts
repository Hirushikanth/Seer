import { Controller, Get } from '@nestjs/common';
import { AppConfig } from '../config/index.js';
import type { LegalVersions } from '../auth/auth.types.js';

@Controller('meta')
export class MetaController {
  constructor(private readonly config: AppConfig) {}

  @Get('legal')
  getLegal(): LegalVersions {
    const config = this.config.get();
    return {
      termsVersion: config.termsVersion,
      privacyNoticeVersion: config.privacyNoticeVersion,
    };
  }
}
