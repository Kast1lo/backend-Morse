import { isTrustedOrigin } from './live-io.adapter';

describe('isTrustedOrigin', () => {
  const trusted = ['http://localhost:4400'];

  it('accepts exactly the frontend origin', () => {
    expect(isTrustedOrigin('http://localhost:4400', trusted)).toBe(true);
  });

  it.each([
    ['another site', 'https://evil.example'],
    ['another port', 'http://localhost:4401'],
    ['a look-alike prefix', 'http://localhost:4400.evil.example'],
    ['https instead of http', 'https://localhost:4400'],
    ['"null" (sandboxed iframes, file://)', 'null'],
    ['no Origin header', undefined],
    [
      'several Origin headers',
      ['http://localhost:4400', 'https://evil.example'],
    ],
  ])('refuses %s', (_name, origin) => {
    expect(isTrustedOrigin(origin, trusted)).toBe(false);
  });
});
