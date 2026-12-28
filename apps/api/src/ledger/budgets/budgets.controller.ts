import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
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
import { BudgetsService } from './budgets.service.js';
import type { Budget, BudgetList, BudgetUser } from './budgets.types.js';

function sessionAuth(req: { readonly auth?: unknown }): SessionContext {
  const auth = req.auth as SessionContext | undefined;
  if (auth === undefined) {
    throw new Error('SessionGuard did not attach an authentication context');
  }
  return auth;
}

function budgetUser(req: { readonly auth?: unknown }): BudgetUser {
  const auth = sessionAuth(req);
  return {
    userId: auth.user.id,
    timeZone: auth.user.timeZone,
    reportingCurrency: auth.user.reportingCurrency,
  };
}

function requestIdOf(req: RequestWithContext, res: ServerResponse): string {
  return req.requestId ?? getResponseRequestId(res);
}

@Controller('budgets')
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  @Get()
  @UseGuards(SessionGuard, UsageLimitGuard)
  list(@Query() query: unknown, @Req() req: SessionHttpRequest): Promise<BudgetList> {
    return this.budgets.list(budgetUser(req), query);
  }

  @Post()
  @HttpCode(201)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.BUDGETS_CREATE)
  create(
    @Body() body: unknown,
    @Req() req: IdempotentHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Budget> {
    const context = requireIdempotencyContext(req);
    return this.budgets.create(context, budgetUser(req), requestIdOf(req, res), body);
  }

  @Patch(':id')
  @HttpCode(200)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.BUDGETS_UPDATE)
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: IdempotentHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Budget> {
    const context = requireIdempotencyContext(req);
    return this.budgets.update(context, budgetUser(req), requestIdOf(req, res), id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.BUDGETS_DELETE)
  remove(
    @Param('id') id: string,
    @Req() req: IdempotentHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    const context = requireIdempotencyContext(req);
    return this.budgets.remove(context, context.userId, requestIdOf(req, res), id);
  }
}
