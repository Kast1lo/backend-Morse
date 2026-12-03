import type { ExecutionContext } from '@nestjs/common';
import { AuthRateLimit, notAuthRateLimited } from './auth-rate-limit.decorator';

class Routes {
  @AuthRateLimit()
  login(this: void) {}

  me(this: void) {}
}

const contextFor = (handler: (this: void) => void) =>
  ({ getHandler: () => handler }) as unknown as ExecutionContext;

describe('AuthRateLimit', () => {
  it('the strict auth throttler counts marked routes', () => {
    expect(notAuthRateLimited(contextFor(Routes.prototype.login))).toBe(false);
  });

  it('and skips every other route', () => {
    expect(notAuthRateLimited(contextFor(Routes.prototype.me))).toBe(true);
  });
});
