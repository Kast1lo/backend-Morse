import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { UploadRateLimit } from '../../core/throttle/upload-rate-limit.decorator';
import { UnsupportedImageError } from './avatar/avatar-image';
import { AvatarService } from './avatar/avatar.service';
import { SearchUsersDto } from './dto/search-users.dto';
import { UpdatePrivacyDto } from './dto/update-privacy.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { USERNAME_PATTERN } from './username';
import type { PublicUser } from './interfaces/user.interface';
import { UsersService } from './users.service';

@ApiTags('users')
@ApiCookieAuth()
@Controller('users')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly avatars: AvatarService,
  ) {}

  // Fixed paths come before /users/:username ("me" and "search" are reserved usernames).

  @Get('me')
  async me(@CurrentUser() user: PublicUser) {
    return { profile: await this.users.getOwnProfile(user.id) };
  }

  @Patch('me')
  async updateProfile(
    @CurrentUser() user: PublicUser,
    @Body() dto: UpdateProfileDto,
  ) {
    return { profile: await this.users.updateProfile(user.id, dto) };
  }

  @Patch('me/privacy')
  async updatePrivacy(
    @CurrentUser() user: PublicUser,
    @Body() dto: UpdatePrivacyDto,
  ) {
    return { profile: await this.users.updatePrivacy(user.id, dto) };
  }

  /** multipart/form-data with the image in the "avatar" field (JPEG, PNG, WebP, GIF, AVIF/HEIF). */
  @Put('me/avatar')
  @UploadRateLimit()
  @UseInterceptors(FileInterceptor('avatar'))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { avatar: { type: 'string', format: 'binary' } },
    },
  })
  async setAvatar(
    @CurrentUser() user: PublicUser,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ) {
    if (!file) {
      throw new BadRequestException('Send the image in the "avatar" field');
    }
    try {
      await this.avatars.set(user.id, file.buffer);
    } catch (e) {
      if (e instanceof UnsupportedImageError) {
        throw new BadRequestException(
          'Unsupported image: use JPEG, PNG, WebP, GIF or AVIF',
        );
      }
      throw e;
    }
    return { profile: await this.users.getOwnProfile(user.id) };
  }

  @Delete('me/avatar')
  async removeAvatar(@CurrentUser() user: PublicUser) {
    await this.avatars.remove(user.id);
    return { profile: await this.users.getOwnProfile(user.id) };
  }

  @Get('search')
  async search(@Query() query: SearchUsersDto) {
    return { users: await this.users.search(query.q) };
  }

  /** Not found, hidden by privacy settings and malformed all answer the same 404. */
  @Get(':username')
  async profile(
    @CurrentUser() user: PublicUser,
    @Param('username') username: string,
  ) {
    const profile = USERNAME_PATTERN.test(username)
      ? await this.users.findProfileByUsername(username, user.id)
      : null;
    if (!profile) throw new NotFoundException('User not found');
    return { profile };
  }
}
