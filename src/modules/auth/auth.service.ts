import {
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PasswordHasher, SignInService } from '@nestjs/authentication';
import { UsersService } from '../users/users.service';
import type { PublicUser } from '../users/user.types';
import type { LoginDto } from './dto/login.dto';
import type { RegisterDto } from './dto/register.dto';
import { LoginAttemptsService } from './login-attempts.service';

export const INVALID_CREDENTIALS = 'Invalid email or password';
export const TOO_MANY_ATTEMPTS =
  'Too many failed sign-in attempts. Try again later.';

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersService,
    private readonly hasher: PasswordHasher,
    private readonly signIn: SignInService,
    private readonly attempts: LoginAttemptsService,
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
}
