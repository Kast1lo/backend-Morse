import type { PublicUser } from '../users/user.types';

// Tells @nestjs/authentication what @CurrentUser() returns across the app.
declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: PublicUser;
  }
}
