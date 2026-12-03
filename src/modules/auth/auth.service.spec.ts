import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  PasswordHasher,
  SessionService,
  SignInService,
} from '@nestjs/authentication';
import type { UsersService } from '../users/users.service';
import type { PublicUser } from '../users/interfaces/user.interface';
import {
  AuthService,
  INVALID_CREDENTIALS,
  OWNS_ROOMS,
  TOO_MANY_ATTEMPTS,
  WRONG_CURRENT_PASSWORD,
} from './auth.service';
import type { LoginAttemptsService } from './login-attempts.service';

const user: PublicUser = {
  id: 'u1',
  email: 'anton@example.com',
  username: 'anton',
  createdAt: new Date(),
};

const statusOf = (e: unknown) => (e as HttpException).getStatus();

describe('AuthService', () => {
  let users: jest.Mocked<
    Pick<
      UsersService,
      | 'create'
      | 'findCredentials'
      | 'getPasswordHash'
      | 'setPasswordHash'
      | 'delete'
      | 'ownsRooms'
    >
  >;
  let hasher: jest.Mocked<Pick<PasswordHasher, 'hash' | 'verify'>>;
  let signIn: jest.Mocked<
    Pick<SignInService, 'signIn' | 'rotateSession' | 'signOutEverywhere'>
  >;
  let attempts: jest.Mocked<
    Pick<LoginAttemptsService, 'isLocked' | 'recordFailure' | 'reset'>
  >;
  let sessions: jest.Mocked<Pick<SessionService, 'revokeAll'>>;
  let service: AuthService;

  beforeEach(() => {
    users = {
      create: jest.fn(),
      findCredentials: jest.fn(),
      getPasswordHash: jest.fn(),
      setPasswordHash: jest.fn(),
      delete: jest.fn(),
      ownsRooms: jest.fn().mockResolvedValue(false),
    };
    hasher = { hash: jest.fn(), verify: jest.fn() };
    signIn = {
      signIn: jest.fn(),
      rotateSession: jest.fn(),
      signOutEverywhere: jest.fn(),
    };
    attempts = {
      isLocked: jest.fn().mockResolvedValue(false),
      recordFailure: jest.fn(),
      reset: jest.fn(),
    };
    sessions = { revokeAll: jest.fn() };
    service = new AuthService(
      users as unknown as UsersService,
      hasher as unknown as PasswordHasher,
      signIn as unknown as SignInService,
      attempts as unknown as LoginAttemptsService,
      sessions as unknown as SessionService,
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

        const error = await service.login(dto).catch((e: unknown) => e);
        expect(statusOf(error)).toBe(HttpStatus.TOO_MANY_REQUESTS);
        expect((error as HttpException).message).toBe(TOO_MANY_ATTEMPTS);
        expect(users.findCredentials).not.toHaveBeenCalled();
        expect(hasher.verify).not.toHaveBeenCalled();
        expect(signIn.signIn).not.toHaveBeenCalled();
      });
    });
  });

  describe('changePassword', () => {
    beforeEach(() => users.getPasswordHash.mockResolvedValue('$scrypt$old'));

    it('stores the new hash, signs out other devices and rotates this session', async () => {
      hasher.verify.mockResolvedValue(true);
      hasher.hash.mockResolvedValue('$scrypt$new');

      await service.changePassword(user, 'sid', 'old password', 'new password');

      expect(hasher.verify).toHaveBeenCalledWith('old password', '$scrypt$old');
      expect(users.setPasswordHash).toHaveBeenCalledWith('u1', '$scrypt$new');
      expect(sessions.revokeAll).toHaveBeenCalledWith('u1', { except: 'sid' });
      expect(signIn.rotateSession).toHaveBeenCalled();
    });

    describe('security', () => {
      it('a wrong current password changes nothing and counts as a failure', async () => {
        hasher.verify.mockResolvedValue(false);

        await expect(
          service.changePassword(user, 'sid', 'guess', 'new password'),
        ).rejects.toThrow(new ForbiddenException(WRONG_CURRENT_PASSWORD));
        expect(users.setPasswordHash).not.toHaveBeenCalled();
        expect(sessions.revokeAll).not.toHaveBeenCalled();
        expect(attempts.recordFailure).toHaveBeenCalledWith(user.email);
      });

      it('a locked account cannot change its password', async () => {
        attempts.isLocked.mockResolvedValue(true);
        const error = await service
          .changePassword(user, 'sid', 'old password', 'new password')
          .catch((e: unknown) => e);
        expect(statusOf(error)).toBe(HttpStatus.TOO_MANY_REQUESTS);
        expect(hasher.verify).not.toHaveBeenCalled();
      });
    });
  });

  describe('deleteAccount', () => {
    beforeEach(() => users.getPasswordHash.mockResolvedValue('$scrypt$hash'));

    it('signs out everywhere, then deletes the user', async () => {
      hasher.verify.mockResolvedValue(true);
      await service.deleteAccount(user, 'password');
      expect(signIn.signOutEverywhere).toHaveBeenCalledWith('u1');
      expect(users.delete).toHaveBeenCalledWith('u1');
    });

    it('a room owner must hand over or delete rooms first, and stays signed in', async () => {
      hasher.verify.mockResolvedValue(true);
      users.ownsRooms.mockResolvedValue(true);
      await expect(service.deleteAccount(user, 'password')).rejects.toThrow(
        new ConflictException(OWNS_ROOMS),
      );
      expect(signIn.signOutEverywhere).not.toHaveBeenCalled();
      expect(users.delete).not.toHaveBeenCalled();
    });

    it('security: a wrong password deletes nothing', async () => {
      hasher.verify.mockResolvedValue(false);
      await expect(service.deleteAccount(user, 'guess')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(users.delete).not.toHaveBeenCalled();
      expect(signIn.signOutEverywhere).not.toHaveBeenCalled();
    });
  });
});
