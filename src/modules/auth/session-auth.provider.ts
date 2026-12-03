import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  SessionCookieProvider,
  type SessionRecord,
} from '@nestjs/authentication';
import { UsersService } from '../users/users.service';
import type { PublicUser } from '../users/interfaces/user.interface';

/** Signs requests in from the session cookie. A deleted user ends their sessions on the next request. */
@Injectable()
export class SessionAuthProvider extends SessionCookieProvider<PublicUser> {
  constructor(
    private readonly users: UsersService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  protected validate(session: SessionRecord): Promise<PublicUser | null> {
    return this.users.findById(session.userId);
  }
}
