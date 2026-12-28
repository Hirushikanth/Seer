import { Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../common/clock.js';
import { AppConfig } from '../config/index.js';
import { AuthService } from './auth.service.js';
import { IDENTITY_RUNTIME } from './auth.constants.js';
import {
  AuthController,
  DeviceResetSessionController,
  DeviceResetsController,
  ProfileDeletionController,
  SecurityController,
  SessionController,
  SessionsController,
  TrustedDevicesController,
} from './auth.controller.js';
import { DatabaseConnection } from './database-connection.js';
import { DeviceResetService } from './device-reset.service.js';
import { DefaultIdentityRuntime } from './identity-runtime.js';
import { ProfileDeletionService } from './profile-deletion.service.js';
import { DeviceAuthGuard, ReauthGuard, SessionGuard } from './session.guard.js';
import { SessionService } from './session.service.js';

@Module({
  controllers: [
    AuthController,
    SessionController,
    SecurityController,
    SessionsController,
    TrustedDevicesController,
    DeviceResetsController,
    DeviceResetSessionController,
    ProfileDeletionController,
  ],
  providers: [
    AppConfig,
    DatabaseConnection,
    { provide: CLOCK, useValue: systemClock },
    { provide: IDENTITY_RUNTIME, useClass: DefaultIdentityRuntime },
    AuthService,
    SessionService,
    DeviceResetService,
    ProfileDeletionService,
    SessionGuard,
    ReauthGuard,
    DeviceAuthGuard,
  ],
  exports: [AppConfig],
})
export class AuthModule {}
