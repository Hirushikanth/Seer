import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { installPlatformKernel } from './common/index.js';
import { getConfig } from './config/index.js';

async function bootstrap(): Promise<void> {
  const config = getConfig();
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  installPlatformKernel(app, { appOrigin: config.appOrigin });
  await app.listen(config.port);

  Logger.log(`Seer API listening on http://127.0.0.1:${config.port}/api/v1`, 'Bootstrap');
}

void bootstrap();
