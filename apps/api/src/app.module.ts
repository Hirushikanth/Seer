import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module.js';
import { HealthController } from './health/health.controller.js';
import { MetaModule } from './meta/meta.module.js';

@Module({
  imports: [AuthModule, MetaModule],
  controllers: [HealthController],
})
export class AppModule {}
