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
import type { CategoryActor, CategoryDto, CategoryListDto } from './category.types.js';
import { CategoriesService } from './categories.service.js';

interface LedgerHttpRequest extends RequestWithContext {
  auth?: { readonly user: { readonly id: string } };
  idempotency?: IdempotencyRequestContext;
}

function actorFrom(req: LedgerHttpRequest, res: ServerResponse): CategoryActor {
  const auth = req.auth;
  if (auth === undefined) throw SeerError.fromCode('UNAUTHENTICATED');
  return {
    userId: auth.user.id,
    requestId: req.requestId ?? getResponseRequestId(res),
  };
}

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @UseGuards(SessionGuard, UsageLimitGuard)
  list(
    @Query() query: unknown,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<CategoryListDto> {
    return this.categories.list(actorFrom(req, res), query);
  }

  @Post()
  @HttpCode(201)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.CATEGORIES_CREATE)
  create(
    @Body() body: unknown,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<CategoryDto> {
    return this.categories.create(
      requireIdempotencyContext(req),
      actorFrom(req, res),
      body,
    );
  }

  @Patch(':id')
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.CATEGORIES_UPDATE)
  update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<CategoryDto> {
    return this.categories.update(
      requireIdempotencyContext(req),
      actorFrom(req, res),
      id,
      body,
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.CATEGORIES_DELETE)
  async remove(
    @Param('id') id: string,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<void> {
    await this.categories.remove(requireIdempotencyContext(req), actorFrom(req, res), id);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.CATEGORIES_ARCHIVE)
  archive(
    @Param('id') id: string,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<CategoryDto> {
    return this.categories.archive(requireIdempotencyContext(req), actorFrom(req, res), id);
  }

  @Post(':id/unarchive')
  @HttpCode(200)
  @UseGuards(UsageLimitGuard)
  @Idempotent(IDEMPOTENCY_SCOPES.CATEGORIES_UNARCHIVE)
  unarchive(
    @Param('id') id: string,
    @Req() req: LedgerHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<CategoryDto> {
    return this.categories.unarchive(requireIdempotencyContext(req), actorFrom(req, res), id);
  }
}
