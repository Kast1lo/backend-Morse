import {
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import type { PasswordHasher, SignInService } from '@nestjs/authentication';
import type { UsersService } from '../users/users.service';
import type { PublicUser } from '../users/user.types';
import {
  AuthService,
  INVALID_CREDENTIALS,
  TOO_MANY_ATTEMPTS,
} from './auth.service';
import type { LoginAttemptsService } from './login-attempts.service';

const user: PublicUser = {
  id: 'u1',
  email: 'anton@example.com',
  username: 'anton',
  createdAt: new Date(),
};

describe('AuthService', () => {
  let users: jest.Mocked<Pick<UsersService, 'create' | 'findCredentials'>>;
  let hasher: jest.Mocked<Pick<PasswordHasher, 'hash' | 'verify'>>;
  let signIn: jest.Mocked<Pick<SignInService, 'signIn'>>;
  let attempts: jest.Mocked<
    Pick<LoginAttemptsService, 'isLocked' | 'recordFailure' | 'reset'>
  >;
  let service: AuthService;

  beforeEach(() => {
    users = { create: jest.fn(), findCredentials: jest.fn() };
    hasher = { hash: jest.fn(), verify: jest.fn() };
    signIn = { signIn: jest.fn() };
    attempts = {
      isLocked: jest.fn(),
      recordFailure: jest.fn(),
      reset: jest.fn(),
    };
    attempts.isLocked.mockResolvedValue(false);
    service = new AuthService(
      users as unknown as UsersService,
      hasher as unknown as PasswordHasher,
      signIn as unknown as SignInService,
      attempts as unknown as LoginAttemptsService,
    );
  });

  describe('register', () => {
    it('stores the hash, never the password, then signs in', async () => {
      hasher.hash.mockResolvedValue('$scrypt$hash');
      users.create.mockResolvedValue(user);

      await expect(
        service.register({
          email: user.email,
          username: 'anton',
          password: 'secret password',
        }),
      ).resolves.toEqual(user);

      expect(users.create).toHaveBeenCalledWith({
        email: user.email,
        username: 'anton',
        passwordHash: '$scrypt$hash',
      });
      expect(JSON.stringify(users.create.mock.calls)).not.toContain(
        'secret password',
      );
      expect(signIn.signIn).toHaveBeenCalledWith('u1', { method: 'register' });
    });

    it('does not sign in when the account could not be created', async () => {
      hasher.hash.mockResolvedValue('$scrypt$hash');
      users.create.mockRejectedValue(new Error('taken'));
      await expect(
        service.register({
          email: user.email,
          username: 'anton',
          password: 'secret password',
        }),
      ).rejects.toThrow('taken');
      expect(signIn.signIn).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    const dto = { email: user.email, password: 'secret password' };

    it('signs in with the right password and clears the failure count', async () => {
      users.findCredentials.mockResolvedValue({
        user,
        passwordHash: '$scrypt$hash',
      });
      hasher.verify.mockResolvedValue(true);

      await expect(service.login(dto)).resolves.toEqual(user);
      expect(attempts.reset).toHaveBeenCalledWith(user.email);
      expect(signIn.signIn).toHaveBeenCalledWith('u1', { method: 'password' });
    });

    describe('security', () => {
      it('wrong password: generic 401, failure recorded, no session', async () => {
        users.findCredentials.mockResolvedValue({
          user,
          passwordHash: '$scrypt$hash',
        });
        hasher.verify.mockResolvedValue(false);

        await expect(service.login(dto)).rejects.toThrow(
          new UnauthorizedException(INVALID_CREDENTIALS),
        );
        expect(attempts.recordFailure).toHaveBeenCalledWith(user.email);
        expect(signIn.signIn).not.toHaveBeenCalled();
      });

      it('unknown email: same error, and the hash check still runs (no timing leak)', async () => {
        users.findCredentials.mockResolvedValue(null);
        hasher.verify.mockResolvedValue(false);

        await expect(service.login(dto)).rejects.toThrow(
          new UnauthorizedException(INVALID_CREDENTIALS),
        );
        expect(hasher.verify).toHaveBeenCalledWith(dto.password, undefined);
        expect(attempts.recordFailure).toHaveBeenCalledWith(user.email);
      });

      it('unknown email never signs in, even if the hash check were to pass', async () => {
        users.findCredentials.mockResolvedValue(null);
        hasher.verify.mockResolvedValue(true);
        await expect(service.login(dto)).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
        expect(signIn.signIn).not.toHaveBeenCalled();
      });

      it('locked account: 429 before any password check', async () => {
        attempts.isLocked.mockResolvedValue(true);

        const error = await service.login(dto).catch((e: HttpException) => e);
        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(
          HttpStatus.TOO_MANY_REQUESTS,
        );
        expect((error as HttpException).message).toBe(TOO_MANY_ATTEMPTS);
        expect(users.findCredentials).not.toHaveBeenCalled();
        expect(hasher.verify).not.toHaveBeenCalled();
        expect(signIn.signIn).not.toHaveBeenCalled();
      });
    });
  });
});
