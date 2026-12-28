import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CLOCK, systemClock } from '../common/clock.js';
import { DatabaseModule } from '../db/index.js';
import { PrivacyController } from './privacy.controller.js';
import { PrivacyService } from './privacy.service.js';

// Privacy contact form lane (POST /privacy-requests). Public module: AuthModule provides the
// lazy AppConfig (rate-limit HMAC key); the route has no guards because no session exists.
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [PrivacyController],
  providers: [PrivacyService, { provide: CLOCK, useValue: systemClock }],
})
export class PrivacyModule {}
