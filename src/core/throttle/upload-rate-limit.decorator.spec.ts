import type { ExecutionContext } from '@nestjs/common';
import {
  notUploadRateLimited,
  UploadRateLimit,
} from './upload-rate-limit.decorator';

class Routes {
  @UploadRateLimit()
  upload(this: void) {}

  other(this: void) {}
}

const contextFor = (handler: (this: void) => void) =>
  ({ getHandler: () => handler }) as unknown as ExecutionContext;

describe('UploadRateLimit', () => {
  it('the upload throttler counts marked routes', () => {
    expect(notUploadRateLimited(contextFor(Routes.prototype.upload))).toBe(
      false,
    );
  });

  it('and skips every other route', () => {
    expect(notUploadRateLimited(contextFor(Routes.prototype.other))).toBe(true);
  });
});
