import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { SessionGuard } from '../../auth/session.guard.js';
import { getResponseRequestId, type RequestWithContext } from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';
import {
  IDEMPOTENCY_SCOPES,
  Idempotent,
  requireIdempotencyContext,
  type IdempotencyRequestContext,
} from '../../idempotency/index.js';
import { UsageLimitGuard } from '../../usagelimits/usage-limit.guard.js';
import type { AccountActor, AccountDto, AccountListDto } from './account.types.js';
import { AccountsService } from './accounts.service.js';

interface LedgerHttpRequest extends RequestWithContext {
  auth?: {
    readonly user: {
      readonly id: string;
      readonly timeZone: string;
      readonly reportingCurrency: string;
    };
  };
  idempotency?: IdempotencyRequestContext;
}

function actorFrom(req: LedgerHttpRequest, res: ServerResponse): AccountActor {
  const auth = req.auth;
  if (auth === undefined) throw SeerError.fromCode('UNAUTHENTICATED');
  return {
    userId: auth.user.id,
    timeZone: auth.user.timeZone,
    reportingCurrency: auth.user.reportingCurrency,
    requestId: req.requestId ?? getResponseRequestId(res),
  };
}

@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @UseGuards(SessionGuard, UsageLimitGuard)
  list(
    @Query() query: unknown,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<AccountListDto> {
    return this.accounts.list(actorFrom(req, res), query);
  }

  @Post()
  @HttpCode(201)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.ACCOUNTS_CREATE)
  create(
    @Body() body: unknown,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<AccountDto> {
    return this.accounts.create(
      requireIdempotencyContext(req),
      actorFrom(req, res),
      body,
    );
  }

  @Get(':id')
  @UseGuards(SessionGuard, UsageLimitGuard)
  get(
    @Param('id') id: string,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<AccountDto> {
    return this.accounts.get(actorFrom(req, res), id);
  }

  @Patch(':id')
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.ACCOUNTS_UPDATE)
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<AccountDto> {
    return this.accounts.update(
      requireIdempotencyContext(req),
      actorFrom(req, res),
      id,
      body,
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.ACCOUNTS_DELETE)
  async remove(
    @Param('id') id: string,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    await this.accounts.remove(requireIdempotencyContext(req), actorFrom(req, res), id);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.ACCOUNTS_ARCHIVE)
  archive(
    @Param('id') id: string,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<AccountDto> {
    return this.accounts.archive(requireIdempotencyContext(req), actorFrom(req, res), id);
  }

  @Post(':id/unarchive')
  @HttpCode(200)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.ACCOUNTS_UNARCHIVE)
  unarchive(
    @Param('id') id: string,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<AccountDto> {
    return this.accounts.unarchive(requireIdempotencyContext(req), actorFrom(req, res), id);
  }

  @Put(':id/opening-balance')
  @HttpCode(200)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.ACCOUNTS_OPENING_BALANCE_UPDATE)
  updateOpeningBalance(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<AccountDto> {
    return this.accounts.updateOpeningBalance(
      requireIdempotencyContext(req),
      actorFrom(req, res),
      id,
      body,
    );
  }
}
