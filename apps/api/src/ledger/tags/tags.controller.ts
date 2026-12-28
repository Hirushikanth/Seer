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
import type { TagActor, TagDto, TagListDto } from './tag.types.js';
import { TagsService } from './tags.service.js';

interface LedgerHttpRequest extends RequestWithContext {
  auth?: { readonly user: { readonly id: string } };
  idempotency?: IdempotencyRequestContext;
}

function actorFrom(req: LedgerHttpRequest, res: ServerResponse): TagActor {
  const auth = req.auth;
  if (auth === undefined) throw SeerError.fromCode('UNAUTHENTICATED');
  return {
    userId: auth.user.id,
    requestId: req.requestId ?? getResponseRequestId(res),
  };
}

@Controller('tags')
export class TagsController {
  constructor(private readonly tags: TagsService) {}

  @Get()
  @UseGuards(SessionGuard, UsageLimitGuard)
  list(
    @Query() query: unknown,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<TagListDto> {
    return this.tags.list(actorFrom(req, res), query);
  }

  @Post()
  @HttpCode(201)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TAGS_CREATE)
  create(
    @Body() body: unknown,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<TagDto> {
    return this.tags.create(requireIdempotencyContext(req), actorFrom(req, res), body);
  }

  @Patch(':id')
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TAGS_UPDATE)
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<TagDto> {
    return this.tags.update(
      requireIdempotencyContext(req),
      actorFrom(req, res),
      id,
      body,
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TAGS_DELETE)
  async remove(
    @Param('id') id: string,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    await this.tags.remove(requireIdempotencyContext(req), actorFrom(req, res), id);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TAGS_ARCHIVE)
  archive(
    @Param('id') id: string,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<TagDto> {
    return this.tags.archive(requireIdempotencyContext(req), actorFrom(req, res), id);
  }

  @Post(':id/unarchive')
  @HttpCode(200)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.TAGS_UNARCHIVE)
  unarchive(
    @Param('id') id: string,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<TagDto> {
    return this.tags.unarchive(requireIdempotencyContext(req), actorFrom(req, res), id);
  }
}
