import { Module } from '@nestjs/common';
import { AuthenticationModule } from '@nestjs/authentication';
import type { IncomingHttpHeaders } from 'node:http';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../core/config/env.validation';
import { UsersModule } from '../users/users.module';
import './auth.types';
import { AuthStorageRegistrar } from './auth-storage.registrar';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginAttemptsService } from './login-attempts.service';
import { SessionAuthProvider } from './session-auth.provider';
import { PrismaSessionStore } from './stores/prisma-session.store';

const MAX_USER_AGENT = 256;

@Module({
  imports: [
    UsersModule,
    // Registers a global guard: every route needs a signed-in user unless marked @Public().
    AuthenticationModule.forRootAsync({
      isGlobal: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => ({
        session: {
          absoluteTtl: `${config.get('SESSION_ABSOLUTE_TTL_DAYS', { infer: true })}d`,
          idleTtl: `${config.get('SESSION_IDLE_TTL_DAYS', { infer: true })}d`,
          // The frontend runs on another origin: let it sign in and send state-changing requests.
          trustedOrigins: config.get('CORS_ORIGINS', { infer: true }),
          // Shown in the user's session list ("Chrome on Linux, 1.2.3.4").
          metadata: (request: {
            headers: IncomingHttpHeaders;
            ip?: string;
          }) => ({
            ip: request.ip ?? null,
            userAgent:
              firstHeader(request.headers['user-agent'])?.slice(
                0,
                MAX_USER_AGENT,
              ) ?? null,
          }),
        },
        // No `accessToken` option: browser sessions only, no JWT access/refresh tokens for now.
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    LoginAttemptsService,
    SessionAuthProvider,
    PrismaSessionStore,
    AuthStorageRegistrar,
  ],
})
export class AuthModule {}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
