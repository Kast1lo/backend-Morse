import type { PublicUser } from '../users/interfaces/user.interface';

// Tells @nestjs/authentication what @CurrentUser() returns across the app.
declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: PublicUser;
  }
}
