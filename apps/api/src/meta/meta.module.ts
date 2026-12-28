import { Module } from '@nestjs/common';
import { AppConfig } from '../config/index.js';
import { DatabaseModule } from '../db/index.js';
import { MetaController } from './meta.controller.js';
import { MetaService } from './meta.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [MetaController],
  providers: [AppConfig, MetaService],
})
export class MetaModule {}
