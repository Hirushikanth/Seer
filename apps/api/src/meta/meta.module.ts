import { Module } from '@nestjs/common';
import { AppConfig } from '../config/index.js';
import { MetaController } from './meta.controller.js';

@Module({
  controllers: [MetaController],
  providers: [AppConfig],
})
export class MetaModule {}
