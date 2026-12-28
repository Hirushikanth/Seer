import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import type { SessionHttpRequest } from '../../auth/http.js';
import type { SessionContext } from '../../auth/auth.types.js';
import { SessionGuard } from '../../auth/session.guard.js';
import { getResponseRequestId, type RequestWithContext } from '../../common/index.js';
import {
  IDEMPOTENCY_SCOPES,
  Idempotent,
  requireIdempotencyContext,
  type IdempotentHttpRequest,
} from '../../idempotency/index.js';
import { UsageLimitGuard } from '../../usagelimits/usage-limit.guard.js';
import { RatesService } from './rates.service.js';
import type { Rate, RateList } from './rates.types.js';

function sessionAuth(req: { readonly auth?: unknown }): SessionContext {
  const auth = req.auth as SessionContext | undefined;
  if (auth === undefined) {
    throw new Error('SessionGuard did not attach an authentication context');
  }
  return auth;
}

function requestIdOf(req: RequestWithContext, res: ServerResponse): string {
  return req.requestId ?? getResponseRequestId(res);
}

@Controller('rates')
export class RatesController {
  constructor(private readonly rates: RatesService) {}

  @Get()
  @UseGuards(SessionGuard, UsageLimitGuard)
  lookup(@Query() query: unknown, @Req() req: SessionHttpRequest): Promise<Rate> {
    return this.rates.lookupRate(sessionAuth(req).user.id, query);
  }

  @Get('manual')
  @UseGuards(SessionGuard, UsageLimitGuard)
  listManual(@Req() req: SessionHttpRequest): Promise<RateList> {
    return this.rates.listManual(sessionAuth(req).user.id);
  }

  @Post('manual')
  @HttpCode(201)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.RATES_MANUAL_CREATE)
  createManual(
    @Body() body: unknown,
    @Req() req: IdempotentHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Rate> {
    const context = requireIdempotencyContext(req);
    return this.rates.createManual(context, context.userId, requestIdOf(req, res), body);
  }

  @Delete('manual/:id')
  @HttpCode(204)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.RATES_MANUAL_DELETE)
  deleteManual(
    @Param('id') id: string,
    @Req() req: IdempotentHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    const context = requireIdempotencyContext(req);
    return this.rates.deleteManual(context, context.userId, requestIdOf(req, res), id);
  }
}
