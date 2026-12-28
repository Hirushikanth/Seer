import { Controller, Get } from '@nestjs/common';
import { AppConfig } from '../config/index.js';
import type { LegalVersions } from '../auth/auth.types.js';
import type { CurrencyList } from './meta.types.js';
import { MetaService } from './meta.service.js';

@Controller('meta')
export class MetaController {
  constructor(
    private readonly config: AppConfig,
    private readonly meta: MetaService,
  ) {}

  @Get('legal')
  getLegal(): LegalVersions {
    const config = this.config.get();
    return {
      termsVersion: config.termsVersion,
      privacyNoticeVersion: config.privacyNoticeVersion,
    };
  }

  @Get('currencies')
  getCurrencies(): Promise<CurrencyList> {
    return this.meta.listCurrencies();
  }
}
