import { SetMetadata, type ExecutionContext } from '@nestjs/common';

const UPLOAD_RATE_LIMIT = Symbol('UPLOAD_RATE_LIMIT');

/**
 * Puts a route under the "upload" throttler (UPLOAD_THROTTLE_LIMIT per UPLOAD_THROTTLE_TTL_MS per IP),
 * on top of the global one. For endpoints that take files: decoding images costs CPU.
 */
export const UploadRateLimit = () => SetMetadata(UPLOAD_RATE_LIMIT, true);

/** skipIf for the "upload" throttler: it only counts routes marked with @UploadRateLimit(). */
export const notUploadRateLimited = (context: ExecutionContext): boolean =>
  Reflect.getMetadata(UPLOAD_RATE_LIMIT, context.getHandler()) !== true;
