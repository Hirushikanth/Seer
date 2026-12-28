import { Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../common/clock.js';
import { AppConfig } from '../config/index.js';
import { AuthService } from './auth.service.js';
import { IDENTITY_RUNTIME } from './auth.constants.js';
import {
  AuthController,
  SecurityController,
  SessionController,
  SessionsController,
  TrustedDevicesController,
} from './auth.controller.js';
import { DatabaseConnection } from './database-connection.js';
import { DefaultIdentityRuntime } from './identity-runtime.js';
import { ReauthGuard, SessionGuard } from './session.guard.js';
import { SessionService } from './session.service.js';

@Module({
  controllers: [
    AuthController,
    SessionController,
    SecurityController,
    SessionsController,
    TrustedDevicesController,
  ],
  providers: [
    AppConfig,
    DatabaseConnection,
    { provide: CLOCK, useValue: systemClock },
    { provide: IDENTITY_RUNTIME, useClass: DefaultIdentityRuntime },
    AuthService,
    SessionService,
    SessionGuard,
    ReauthGuard,
  ],
  exports: [AppConfig],
})
export class AuthModule {}
