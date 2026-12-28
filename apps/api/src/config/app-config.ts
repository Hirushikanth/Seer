import { Injectable } from '@nestjs/common';
import { getConfig, type ApiConfig } from './api-config.js';

// Injectable, lazy accessor for the validated API configuration. Constructing this provider does
// not read the environment, so unit tests that compile AppModule without secrets (for example the
// health controller spec) stay DB- and env-free; the real configuration is validated on first use
// (bootstrap calls getConfig() before listen(), and every request-scoped service path calls get()).
@Injectable()
export class AppConfig {
  get(): ApiConfig {
    return getConfig();
  }
}
