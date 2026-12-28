import { Module } from '@nestjs/common';
import { AppConfig } from '../config/index.js';
import { MetaController } from './meta.controller.js';
import { MetaService } from './meta.service.js';

@Module({
  controllers: [MetaController],
  providers: [AppConfig, MetaService],
})
export class MetaModule {}
