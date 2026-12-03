import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { isUUID } from 'class-validator';
import type { PublicUser } from '../users/interfaces/user.interface';
import { ConversationsService } from './conversations.service';
import { OpenDirectDto } from './dto/open-direct.dto';

@ApiTags('conversations')
@ApiCookieAuth()
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Get()
  async list(@CurrentUser() user: PublicUser) {
    return { conversations: await this.conversations.list(user.id) };
  }

  /** Opens the direct conversation with someone: 201 when it was just created, 200 when it existed. */
  @Post('direct')
  async openDirect(
    @CurrentUser() user: PublicUser,
    @Body() dto: OpenDirectDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { conversation, created } = await this.conversations.openDirect(
      user.id,
      dto.username,
    );
    res.status(created ? 201 : 200);
    return { conversation };
  }

  @Get(':id')
  async get(@CurrentUser() user: PublicUser, @Param('id') id: string) {
    if (!isUUID(id)) throw new NotFoundException('Conversation not found');
    return { conversation: await this.conversations.get(user.id, id) };
  }
}
