import { All, Controller, Post, Req, Res } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiCookieAuth, ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { UploadRateLimit } from '../../core/throttle/upload-rate-limit.decorator';
import type { PublicUser } from '../users/interfaces/user.interface';
import { UploadsService } from './uploads.service';

/**
 * tus endpoints (https://tus.io), used by tus-js-client on the frontend. Signed-in users only,
 * like every route: the global guard runs first, then tus takes the raw request.
 */
@ApiExcludeController()
@ApiCookieAuth()
@Controller('materials/uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  /** Starts an upload: Upload-Length, Upload-Metadata (conversationId, filename). */
  @Post()
  @UploadRateLimit()
  create(
    @CurrentUser() user: PublicUser,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.uploads.handle(user.id, req, res);
  }

  /**
   * HEAD (where did it stop?), PATCH (next chunk), DELETE (cancel). A big file is many chunks:
   * these are not counted by the per-IP request limit; tus itself checks ownership and offsets.
   */
  @All(':id')
  @SkipThrottle()
  chunk(
    @CurrentUser() user: PublicUser,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!['HEAD', 'PATCH', 'DELETE'].includes(req.method)) {
      res.status(405).set('Allow', 'HEAD, PATCH, DELETE').end();
      return;
    }
    return this.uploads.handle(user.id, req, res);
  }
}
