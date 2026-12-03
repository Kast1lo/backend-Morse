import { SetMetadata, type ExecutionContext } from '@nestjs/common';

const AUTH_RATE_LIMIT = Symbol('AUTH_RATE_LIMIT');

/**
 * Puts a route under the strict "auth" throttler (AUTH_THROTTLE_LIMIT per AUTH_THROTTLE_TTL_MS per IP),
 * on top of the global one. For endpoints that take passwords.
 */
export const AuthRateLimit = () => SetMetadata(AUTH_RATE_LIMIT, true);

/** skipIf for the "auth" throttler: it only counts routes marked with @AuthRateLimit(). */
export const notAuthRateLimited = (context: ExecutionContext): boolean =>
  Reflect.getMetadata(AUTH_RATE_LIMIT, context.getHandler()) !== true;
