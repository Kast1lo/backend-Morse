import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { PublicUser } from '../users/interfaces/user.interface';
import {
  InviteDto,
  MemberRefDto,
  RoomTitleDto,
  SetRoleDto,
} from './dto/room.dto';
import { RoomsService } from './rooms.service';

/** Malformed ids answer like missing ones. */
const Id = (name: string) =>
  Param(name, new ParseUUIDPipe({ errorHttpStatusCode: 404 }));

/** Group rooms: docs/rooms-spec.md. */
@ApiTags('rooms')
@ApiCookieAuth()
@Controller('rooms')
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Post()
  async create(@CurrentUser() user: PublicUser, @Body() dto: RoomTitleDto) {
    return { room: await this.rooms.create(user.id, dto.title) };
  }

  @Get()
  async list(@CurrentUser() user: PublicUser) {
    return { rooms: await this.rooms.list(user.id) };
  }

  // Fixed paths before /rooms/:id.

  @Get('invites')
  async myInvites(@CurrentUser() user: PublicUser) {
    return { invites: await this.rooms.myInvites(user.id) };
  }

  @Post('invites/:inviteId/accept')
  @HttpCode(200)
  async accept(
    @CurrentUser() user: PublicUser,
    @Id('inviteId') inviteId: string,
  ) {
    return { room: await this.rooms.acceptInvite(user.id, inviteId) };
  }

  @Post('invites/:inviteId/decline')
  @HttpCode(204)
  async decline(
    @CurrentUser() user: PublicUser,
    @Id('inviteId') inviteId: string,
  ) {
    await this.rooms.declineInvite(user.id, inviteId);
  }

  @Get(':id')
  async get(@CurrentUser() user: PublicUser, @Id('id') id: string) {
    return { room: await this.rooms.view(user.id, id) };
  }

  @Patch(':id')
  async rename(
    @CurrentUser() user: PublicUser,
    @Id('id') id: string,
    @Body() dto: RoomTitleDto,
  ) {
    return { room: await this.rooms.rename(user.id, id, dto.title) };
  }

  @Delete(':id')
  @HttpCode(204)
  async delete(@CurrentUser() user: PublicUser, @Id('id') id: string) {
    await this.rooms.delete(user.id, id);
  }

  // --- Invitations ---

  @Post(':id/invites')
  async invite(
    @CurrentUser() user: PublicUser,
    @Id('id') id: string,
    @Body() dto: InviteDto,
  ) {
    return { invite: await this.rooms.invite(user.id, id, dto.username) };
  }

  @Get(':id/invites')
  async roomInvites(@CurrentUser() user: PublicUser, @Id('id') id: string) {
    return { invites: await this.rooms.roomInvites(user.id, id) };
  }

  @Delete(':id/invites/:inviteId')
  @HttpCode(204)
  async cancelInvite(
    @CurrentUser() user: PublicUser,
    @Id('id') id: string,
    @Id('inviteId') inviteId: string,
  ) {
    await this.rooms.cancelInvite(user.id, id, inviteId);
  }

  // --- Members ---

  /** The owner rejoins their room. */
  @Post(':id/join')
  @HttpCode(200)
  async join(@CurrentUser() user: PublicUser, @Id('id') id: string) {
    return { room: await this.rooms.join(user.id, id) };
  }

  @Post(':id/leave')
  @HttpCode(204)
  async leave(@CurrentUser() user: PublicUser, @Id('id') id: string) {
    await this.rooms.leave(user.id, id);
  }

  @Delete(':id/members/:userId')
  @HttpCode(204)
  async remove(
    @CurrentUser() user: PublicUser,
    @Id('id') id: string,
    @Id('userId') userId: string,
  ) {
    await this.rooms.remove(user.id, id, userId);
  }

  @Put(':id/members/:userId/role')
  async setRole(
    @CurrentUser() user: PublicUser,
    @Id('id') id: string,
    @Id('userId') userId: string,
    @Body() dto: SetRoleDto,
  ) {
    return { room: await this.rooms.setRole(user.id, id, userId, dto.role) };
  }

  // --- Pro support ---

  /** The owner asks a member to support the room. */
  @Post(':id/support-request')
  @HttpCode(200)
  async requestSupport(
    @CurrentUser() user: PublicUser,
    @Id('id') id: string,
    @Body() dto: MemberRefDto,
  ) {
    return { room: await this.rooms.requestSupport(user.id, id, dto.userId) };
  }

  /** A Pro member agrees to support the room. */
  @Post(':id/support')
  @HttpCode(200)
  async support(@CurrentUser() user: PublicUser, @Id('id') id: string) {
    return { room: await this.rooms.support(user.id, id) };
  }

  @Delete(':id/support')
  @HttpCode(204)
  async stopSupport(@CurrentUser() user: PublicUser, @Id('id') id: string) {
    await this.rooms.stopSupport(user.id, id);
  }

  // --- Ownership ---

  @Post(':id/ownership-offer')
  @HttpCode(200)
  async offerOwnership(
    @CurrentUser() user: PublicUser,
    @Id('id') id: string,
    @Body() dto: MemberRefDto,
  ) {
    return { room: await this.rooms.offerOwnership(user.id, id, dto.userId) };
  }

  @Delete(':id/ownership-offer')
  @HttpCode(204)
  async cancelOwnershipOffer(
    @CurrentUser() user: PublicUser,
    @Id('id') id: string,
  ) {
    await this.rooms.cancelOwnershipOffer(user.id, id);
  }

  @Post(':id/ownership-offer/accept')
  @HttpCode(200)
  async acceptOwnership(@CurrentUser() user: PublicUser, @Id('id') id: string) {
    return { room: await this.rooms.acceptOwnership(user.id, id) };
  }
}
