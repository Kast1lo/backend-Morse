import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import {
  CurrentSession,
  CurrentUser,
  Public,
  SessionService,
  SignInService,
  type SessionRecord,
} from '@nestjs/authentication';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { AuthRateLimit } from '../../core/throttle/auth-rate-limit.decorator';
import type { PublicUser } from '../users/interfaces/user.interface';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ChangePasswordDto, DeleteAccountDto } from './dto/account.dto';

/** Session ids are SHA-256 digests in base64url (43 characters). */
const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;

@ApiTags('auth')
@ApiCookieAuth()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly signIn: SignInService,
    private readonly sessions: SessionService,
  ) {}

  @Public()
  @AuthRateLimit()
  @Post('register')
  async register(@Body() dto: RegisterDto) {
    return { user: await this.auth.register(dto) };
  }

  @Public()
  @AuthRateLimit()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginDto) {
    return { user: await this.auth.login(dto) };
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(): Promise<void> {
    await this.signIn.signOut();
  }

  /** Ends every session of this user, this one included. */
  @Post('logout-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logoutAll(@CurrentUser() user: PublicUser): Promise<void> {
    await this.signIn.signOutEverywhere(user.id);
  }

  @Get('me')
  me(@CurrentUser() user: PublicUser) {
    return { user };
  }

  @Get('sessions')
  async listSessions(
    @CurrentUser() user: PublicUser,
    @CurrentSession() current: SessionRecord,
  ) {
    const sessions = await this.sessions.list(user.id);
    return {
      sessions: sessions.map((s) => ({
        id: s.id,
        current: s.id === current.id,
        createdAt: s.createdAt,
        lastActiveAt: s.lastActiveAt,
        expiresAt: s.expiresAt,
        ip: typeof s.metadata?.ip === 'string' ? s.metadata.ip : null,
        userAgent:
          typeof s.metadata?.userAgent === 'string'
            ? s.metadata.userAgent
            : null,
      })),
    };
  }

  /** Signs out one device. Someone else's session id answers 404, exactly like an unknown one. */
  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeSession(
    @CurrentUser() user: PublicUser,
    @Param('id') id: string,
  ): Promise<void> {
    if (
      !SESSION_ID.test(id) ||
      !(await this.sessions.revoke(id, { userId: user.id }))
    ) {
      throw new NotFoundException('Session not found');
    }
  }

  @AuthRateLimit()
  @Post('password')
  @HttpCode(HttpStatus.NO_CONTENT)
  async changePassword(
    @CurrentUser() user: PublicUser,
    @CurrentSession() session: SessionRecord,
    @Body() dto: ChangePasswordDto,
  ): Promise<void> {
    await this.auth.changePassword(
      user,
      session.id,
      dto.currentPassword,
      dto.newPassword,
    );
  }

  /** POST rather than DELETE with a body: some proxies drop DELETE bodies. */
  @AuthRateLimit()
  @Post('delete-account')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteAccount(
    @CurrentUser() user: PublicUser,
    @Body() dto: DeleteAccountDto,
  ): Promise<void> {
    await this.auth.deleteAccount(user, dto.password);
  }
}
