import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AvatarService } from './avatar.service';

@ApiTags('users')
@ApiCookieAuth()
@Controller('avatars')
export class AvatarsController {
  constructor(private readonly avatars: AvatarService) {}

  /**
   * Serves an avatar to signed-in users. The id is unguessable and changes with every upload,
   * so the response can be cached forever.
   */
  @Get(':avatarId')
  async get(
    @Param('avatarId') avatarId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.avatars.open(avatarId);
    if (!file) throw new NotFoundException('Avatar not found');
    res.set({
      // Always our own WebP: never what the stored object claims to be.
      'Content-Type': 'image/webp',
      'Cache-Control': 'private, max-age=31536000, immutable',
      // Loaded by <img> on the frontend (same site, another port in development).
      'Cross-Origin-Resource-Policy': 'same-site',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    return new StreamableFile(file.body, { length: file.contentLength });
  }
}
