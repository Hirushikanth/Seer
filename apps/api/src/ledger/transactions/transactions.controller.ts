import {
  Body,
  Controller,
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
import { AppConfig } from '../../config/index.js';
import { requireAuthContext, requestMeta, type SessionHttpRequest } from '../../auth/http.js';
import { SessionGuard } from '../../auth/session.guard.js';
import {
  IDEMPOTENCY_SCOPES,
  Idempotent,
  requireIdempotencyContext,
  type IdempotentHttpRequest,
} from '../../idempotency/index.js';
import { rateLimitAddressHash } from '../../ratelimit/index.js';
import { UsageLimitGuard } from '../../usagelimits/usage-limit.guard.js';
import { TransactionsService } from './transactions.service.js';
import type {
  CorrectionResultDto,
  LedgerRequestMeta,
  TransactionDto,
  TransactionListDto,
} from './transactions.types.js';

type TransactionsRequest = SessionHttpRequest & IdempotentHttpRequest;

@Controller('transactions')
export class TransactionsController {
  constructor(
    private readonly transactions: TransactionsService,
    private readonly config: AppConfig,
  ) {}

  private metaFor(req: TransactionsRequest, res: ServerResponse): LedgerRequestMeta {
    const meta = requestMeta(req, res);
    return {
      requestId: meta.requestId,
      addressHash: rateLimitAddressHash(this.config.get().rateLimitHmacKey, meta.address),
    };
  }

  @Get()
  @UseGuards(SessionGuard, UsageLimitGuard)
  list(
    @Query() query: unknown,
    @Req() req: SessionHttpRequest,
  ): Promise<TransactionListDto> {
    const auth = requireAuthContext(req);
    return this.transactions.list(auth.user.id, auth.user.timeZone, query);
  }

  @Post()
  @HttpCode(201)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TRANSACTIONS_CREATE)
  create(
    @Body() body: unknown,
    @Req() req: TransactionsRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<TransactionDto> {
    return this.transactions.create(requireIdempotencyContext(req), body, this.metaFor(req, res));
  }

  @Get(':id')
  @UseGuards(SessionGuard, UsageLimitGuard)
  get(@Param('id') id: string, @Req() req: SessionHttpRequest): Promise<TransactionDto> {
    const auth = requireAuthContext(req);
    return this.transactions.get(auth.user.id, id);
  }

  @Post(':id/reverse')
  @HttpCode(201)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TRANSACTIONS_REVERSE)
  reverse(
    @Param('id') id: string,
    @Req() req: TransactionsRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<TransactionDto> {
    return this.transactions.reverse(
      requireIdempotencyContext(req),
      id,
      this.metaFor(req, res),
    );
  }

  @Post(':id/correct')
  @HttpCode(201)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TRANSACTIONS_CORRECT)
  correct(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: TransactionsRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<CorrectionResultDto> {
    return this.transactions.correct(
      requireIdempotencyContext(req),
      id,
      body,
      this.metaFor(req, res),
    );
  }
}
