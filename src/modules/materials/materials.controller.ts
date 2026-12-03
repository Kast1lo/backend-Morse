import { pipeline } from 'node:stream/promises';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { StorageService } from '../../core/storage/storage.service';
import { UploadRateLimit } from '../../core/throttle/upload-rate-limit.decorator';
import type { PublicUser } from '../users/interfaces/user.interface';
import { AddLinkDto, ListMaterialsQuery } from './dto/material.dto';
import { attachmentHeader } from './file-name';
import type { PreviewSize } from './interfaces/material.interface';
import { previewKey } from './materials.constants';
import { MaterialsService } from './materials.service';
import { singleByteRange } from './range';

const Id = (name: string) =>
  Param(name, new ParseUUIDPipe({ errorHttpStatusCode: 404 }));

/** User files are never rendered by the browser: no scripts, no frames, no sniffing. */
const LOCKED_DOWN = {
  'Cross-Origin-Resource-Policy': 'same-site',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'X-Content-Type-Options': 'nosniff',
};

/** The library of a conversation: files and links its members share. */
@ApiTags('materials')
@ApiCookieAuth()
@Controller()
export class MaterialsController {
  private readonly logger = new Logger(MaterialsController.name);

  constructor(
    private readonly materials: MaterialsService,
    private readonly storage: StorageService,
  ) {}

  @Get('conversations/:id/materials')
  list(
    @CurrentUser() user: PublicUser,
    @Id('id') conv: string,
    @Query() query: ListMaterialsQuery,
  ) {
    return this.materials.list(user.id, conv, query);
  }

  @Post('conversations/:id/materials/links')
  @UploadRateLimit()
  async addLink(
    @CurrentUser() user: PublicUser,
    @Id('id') conv: string,
    @Body() dto: AddLinkDto,
  ) {
    return { material: await this.materials.addLink(user.id, conv, dto.url) };
  }

  /** How much space my files take, and my limit. */
  @Get('materials/storage')
  async storageUsage(@CurrentUser() user: PublicUser) {
    return { storage: await this.materials.quota(user.id) };
  }

  /** Every file I uploaded, largest first, including ones in rooms I have left. */
  @Get('materials/mine')
  async mine(@CurrentUser() user: PublicUser) {
    return { materials: await this.materials.mine(user.id) };
  }

  @Get('materials/:id')
  async get(@CurrentUser() user: PublicUser, @Id('id') id: string) {
    return { material: await this.materials.view(user.id, id) };
  }

  /**
   * Downloads the file, always as an attachment and as plain bytes, whatever it contains.
   * Supports one byte range (resuming downloads, seeking in videos).
   */
  @Get('materials/:id/file')
  @SkipThrottle()
  async file(
    @CurrentUser() user: PublicUser,
    @Id('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.materials.fileFor(user.id, id);
    if (!file) throw new NotFoundException('File not found');
    const range = singleByteRange(req.headers.range);
    const object = await this.storage.getRange(id, range);
    if (object === null) throw new NotFoundException('File not found');
    res.set({
      ...LOCKED_DOWN,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': attachmentHeader(file.name),
      'Cache-Control': 'private, no-cache',
      'Accept-Ranges': 'bytes',
    });
    if (object === 'unsatisfiable') {
      res.status(416).set('Content-Range', `bytes */${file.size}`).end();
      return;
    }
    if (object.contentLength !== undefined) {
      res.set('Content-Length', String(object.contentLength));
    }
    if (range && object.contentRange) {
      res.status(206).set('Content-Range', object.contentRange);
    }
    await pipeline(object.body, res).catch((error: unknown) => {
      // The client went away mid-download: normal on bad networks.
      this.logger.debug({ err: error }, 'Download interrupted');
    });
  }

  /** Our own WebP previews (images, link pictures). */
  @Get('materials/:id/preview/:size')
  async preview(
    @CurrentUser() user: PublicUser,
    @Id('id') id: string,
    @Param('size') size: string,
    @Res() res: Response,
  ): Promise<void> {
    if (size !== 'thumb' && size !== 'large') {
      throw new NotFoundException('Preview not found');
    }
    if (!(await this.materials.previewFor(user.id, id))) {
      throw new NotFoundException('Preview not found');
    }
    const object = await this.storage.get(previewKey(id, size as PreviewSize));
    if (!object) throw new NotFoundException('Preview not found');
    res.set({
      ...LOCKED_DOWN,
      'Content-Type': 'image/webp',
      'Cache-Control': 'private, max-age=86400',
    });
    if (object.contentLength !== undefined) {
      res.set('Content-Length', String(object.contentLength));
    }
    await pipeline(object.body, res).catch(() => undefined);
  }

  @Delete('materials/:id')
  @HttpCode(204)
  async remove(@CurrentUser() user: PublicUser, @Id('id') id: string) {
    await this.materials.remove(user.id, id);
  }
}
