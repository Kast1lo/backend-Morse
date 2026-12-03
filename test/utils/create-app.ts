import type { Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  getOptionsToken,
  type ThrottlerModuleOptions,
} from '@nestjs/throttler';

export interface TestAppOptions {
  /** Extra env vars, applied before the app module (and its config) is loaded. */
  env?: Record<string, string>;
  controllers?: Type[];
  throttle?: { ttl: number; limit: number };
  /** Providers replaced by test doubles, e.g. storage that is not available locally. */
  overrides?: { provide: unknown; useValue: unknown }[];
}

/**
 * Builds the real app exactly as main.ts does (same module, same configureApp).
 * Modules are loaded lazily so `env` overrides take effect: call it once per test file.
 */
export async function createTestApp(
  options: TestAppOptions = {},
): Promise<NestExpressApplication> {
  Object.assign(process.env, options.env);
  const { AppModule } = await import('../../src/app.module.js');
  const { configureApp } = await import('../../src/app.setup.js');

  let builder = Test.createTestingModule({
    imports: [AppModule],
    controllers: options.controllers ?? [],
  });
  if (options.throttle) {
    builder = builder.overrideProvider(getOptionsToken()).useValue({
      throttlers: [options.throttle],
    } satisfies ThrottlerModuleOptions);
  }
  for (const { provide, useValue } of options.overrides ?? []) {
    builder = builder.overrideProvider(provide).useValue(useValue);
  }
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bodyParser: false,
  });
  configureApp(app);
  await app.init();
  return app;
}
