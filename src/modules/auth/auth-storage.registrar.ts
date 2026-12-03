import { Injectable } from '@nestjs/common';
import { AuthenticationStorage } from '@nestjs/authentication';
import { PrismaSessionStore } from './stores/prisma-session.store';

/** Puts the PostgreSQL session store in place of the module's in-memory default. */
@Injectable()
export class AuthStorageRegistrar {
  constructor(storage: AuthenticationStorage, sessions: PrismaSessionStore) {
    storage.registerSource({ sessions });
  }
}
