import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { requestMeta, type SessionHttpRequest } from '../../auth/http.js';
import { SessionGuard } from '../../auth/session.guard.js';
import { canonicalizeJson, getResponseRequestId } from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';
import { AppConfig } from '../../config/index.js';
import {
  IDEMPOTENCY_SCOPES,
  Idempotent,
  requireIdempotencyContext,
  type IdempotentHttpRequest,
} from '../../idempotency/index.js';
import { rateLimitAddressHash } from '../../ratelimit/index.js';
import { UsageLimitGuard } from '../../usagelimits/usage-limit.guard.js';
import type { TransactionDto } from '../transactions/transactions.types.js';
import type { Draft, DraftActor, DraftList } from './draft.types.js';
import { DraftsService } from './drafts.service.js';

// Contract section 1: a draft payload is at most 16 KB. Enforced before validation so an
// oversized body always returns 413 PAYLOAD_TOO_LARGE (the platform middleware already caps JSON
// bodies at 32 KB).
const MAX_DRAFT_PAYLOAD_BYTES = 16384;

type DraftsRequest = SessionHttpRequest & IdempotentHttpRequest;

function assertDraftPayloadSize(body: unknown): void {
  let serialized: string;
  try {
    serialized = canonicalizeJson(body);
  } catch {
    // Non-canonicalizable bodies (for example non-integer numbers or lone surrogates) are
    // rejected by structural validation with 422; still measure their JSON size first so an
    // oversized payload always returns 413 PAYLOAD_TOO_LARGE.
    try {
      const fallback = JSON.stringify(body);
      if (fallback !== undefined && Buffer.byteLength(fallback, 'utf8') > MAX_DRAFT_PAYLOAD_BYTES) {
        throw SeerError.fromCode('PAYLOAD_TOO_LARGE');
      }
    } catch (error) {
      if (error instanceof SeerError) throw error;
    }
    return;
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_DRAFT_PAYLOAD_BYTES) {
    throw SeerError.fromCode('PAYLOAD_TOO_LARGE');
  }
}

@Controller('transaction-drafts')
export class DraftsController {
  constructor(
    private readonly drafts: DraftsService,
    private readonly config: AppConfig,
  ) {}

  private actorFor(req: DraftsRequest, res: ServerResponse): DraftActor {
    const auth = req.auth;
    if (auth === undefined) throw SeerError.fromCode('UNAUTHENTICATED');
    const meta = requestMeta(req, res);
    return {
      userId: auth.user.id,
      requestId: req.requestId ?? getResponseRequestId(res),
      addressHash: rateLimitAddressHash(this.config.get().rateLimitHmacKey, meta.address),
    };
  }

  @Get()
  @UseGuards(SessionGuard, UsageLimitGuard)
  list(
    @Query() query: unknown,
    @Req() req: DraftsRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<DraftList> {
    return this.drafts.list(this.actorFor(req, res), query);
  }

  @Post()
  @HttpCode(201)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TRANSACTION_DRAFTS_CREATE)
  create(
    @Body() body: unknown,
    @Req() req: DraftsRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Draft> {
    assertDraftPayloadSize(body);
    return this.drafts.create(requireIdempotencyContext(req), this.actorFor(req, res), body);
  }

  @Get(':id')
  @UseGuards(SessionGuard, UsageLimitGuard)
  get(
    @Param('id') id: string,
    @Req() req: DraftsRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Draft> {
    return this.drafts.get(this.actorFor(req, res), id);
  }

  @Put(':id')
  @HttpCode(200)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TRANSACTION_DRAFTS_REPLACE)
  replace(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: DraftsRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Draft> {
    assertDraftPayloadSize(body);
    return this.drafts.replace(
      requireIdempotencyContext(req),
      this.actorFor(req, res),
      id,
      body,
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TRANSACTION_DRAFTS_DELETE)
  async remove(
    @Param('id') id: string,
    @Req() req: DraftsRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    await this.drafts.remove(requireIdempotencyContext(req), this.actorFor(req, res), id);
  }

  @Post(':id/post')
  @HttpCode(201)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TRANSACTION_DRAFTS_POST)
  post(
    @Param('id') id: string,
    @Req() req: DraftsRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<TransactionDto> {
    return this.drafts.post(requireIdempotencyContext(req), this.actorFor(req, res), id);
  }
}
