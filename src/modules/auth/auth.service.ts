import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  PasswordHasher,
  SessionService,
  SignInService,
} from '@nestjs/authentication';
import { UsersService } from '../users/users.service';
import type { PublicUser } from '../users/interfaces/user.interface';
import type { LoginDto } from './dto/login.dto';
import type { RegisterDto } from './dto/register.dto';
import { LoginAttemptsService } from './login-attempts.service';

export const INVALID_CREDENTIALS = 'Invalid email or password';
export const TOO_MANY_ATTEMPTS =
  'Too many failed sign-in attempts. Try again later.';
export const OWNS_ROOMS =
  'Transfer or delete the rooms you own before deleting your account';
export const WRONG_CURRENT_PASSWORD = 'Current password is incorrect';

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersService,
    private readonly hasher: PasswordHasher,
    private readonly signIn: SignInService,
    private readonly attempts: LoginAttemptsService,
    private readonly sessions: SessionService,
  ) {}

  /** Creates the account and signs this browser in (the session cookie is set on the response). */
  async register(dto: RegisterDto): Promise<PublicUser> {
    const user = await this.users.create({
      email: dto.email,
      username: dto.username,
      passwordHash: await this.hasher.hash(dto.password),
    });
    await this.signIn.signIn(user.id, { method: 'register' });
    return user;
  }

  async login(dto: LoginDto): Promise<PublicUser> {
    if (await this.attempts.isLocked(dto.email)) {
      throw new HttpException(TOO_MANY_ATTEMPTS, HttpStatus.TOO_MANY_REQUESTS);
    }

    const found = await this.users.findCredentials(dto.email);
    // Always runs a full hash check (a dummy one for unknown emails), so the response time
    // does not reveal whether the email is registered.
    const valid = await this.hasher.verify(dto.password, found?.passwordHash);
    if (!valid || !found) {
      await this.attempts.recordFailure(dto.email);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    await this.attempts.reset(dto.email);
    await this.signIn.signIn(found.user.id, { method: 'password' });
    return found.user;
  }

  /**
   * Changes the password after checking the current one. Every other device is signed out,
   * and this browser gets a new session id.
   */
  async changePassword(
    user: PublicUser,
    currentSessionId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    await this.confirmPassword(user, currentPassword);
    await this.users.setPasswordHash(
      user.id,
      await this.hasher.hash(newPassword),
    );
    await this.sessions.revokeAll(user.id, { except: currentSessionId });
    await this.signIn.rotateSession();
  }

  /** Deletes the account after checking the password; all sessions end and the cookie is cleared. */
  async deleteAccount(user: PublicUser, password: string): Promise<void> {
    await this.confirmPassword(user, password);
    // Checked before signing out, so a refused deletion leaves the user signed in.
    if (await this.users.ownsRooms(user.id)) {
      throw new ConflictException(OWNS_ROOMS);
    }
    await this.signIn.signOutEverywhere(user.id);
    await this.users.delete(user.id);
  }

  /**
   * Re-checks the password of a signed-in user. Failures count towards the same per-account lock as
   * sign-in, so a stolen session cannot be used to guess the password either.
   */
  private async confirmPassword(
    user: PublicUser,
    password: string,
  ): Promise<void> {
    if (await this.attempts.isLocked(user.email)) {
      throw new HttpException(TOO_MANY_ATTEMPTS, HttpStatus.TOO_MANY_REQUESTS);
    }
    const valid = await this.hasher.verify(
      password,
      await this.users.getPasswordHash(user.id),
    );
    if (!valid) {
      await this.attempts.recordFailure(user.email);
      // 403, not 401: the session is fine, only the confirmation failed.
      throw new ForbiddenException(WRONG_CURRENT_PASSWORD);
    }
    await this.attempts.reset(user.email);
  }
}
