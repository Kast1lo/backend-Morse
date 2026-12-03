import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { LiveIoAdapter } from './core/realtime/live-io.adapter';
import { REDIS } from './core/redis/redis.constants';
import {
  NodeEnv,
  type EnvironmentVariables,
} from './core/config/env.validation';

export const API_PREFIX = 'api';

/**
 * Everything that makes the HTTP layer safe and consistent.
 * Used by main.ts and by the e2e tests, so tests exercise the real configuration.
 */
export function configureApp(
  app: NestExpressApplication,
): NestExpressApplication {
  const config =
    app.get<ConfigService<EnvironmentVariables, true>>(ConfigService);
  const isProduction =
    config.get('NODE_ENV', { infer: true }) === NodeEnv.Production;

  app.useLogger(app.get(Logger));
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();

  // Client IPs come from X-Forwarded-For only when we know a proxy put them there.
  app.set('trust proxy', config.get('TRUST_PROXY', { infer: true }));

  // Security headers (CSP, HSTS, nosniff, frameguard...) and no X-Powered-By.
  app.use(helmet());

  // Only the Morse frontend may call the API from a browser.
  const origins = config.get('CORS_ORIGINS', { infer: true });
  app.enableCors({
    origin: origins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    maxAge: 600,
  });

  // Cross-site form/fetch writes are refused (Fetch Metadata + Origin check). The frontend is trusted.
  app.enableCsrfProtection({ trustedOrigins: origins });

  // Live typing over WebSocket: only from the frontend's origin, small frames, messages in order.
  // Shared through Redis, so several servers act as one.
  app.useWebSocketAdapter(new LiveIoAdapter(app, origins, app.get(REDIS)));

  // Small bodies by default: large uploads will get their own endpoint (tus).
  const limit = config.get('BODY_LIMIT', { infer: true });
  app.useBodyParser('json', { limit });
  app.useBodyParser('urlencoded', { limit, extended: false });

  // Reject unknown fields instead of silently passing them on (mass assignment).
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      // In production, do not echo back what the validator saw.
      disableErrorMessages: isProduction,
    }),
  );

  // API docs are a map of the attack surface: never served in production.
  if (!isProduction) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('Morse API')
        .setVersion('0.1')
        .addBearerAuth()
        .build(),
    );
    SwaggerModule.setup(`${API_PREFIX}/docs`, app, document);
  }

  return app;
}
