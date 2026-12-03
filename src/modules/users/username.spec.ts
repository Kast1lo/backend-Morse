import { isReservedUsername, USERNAME_PATTERN } from './username';

describe('usernames', () => {
  it.each(['anton', 'anton_k', 'A_1', 'abc', 'a'.repeat(32)])(
    'accepts %s',
    (name) => {
      expect(USERNAME_PATTERN.test(name)).toBe(true);
    },
  );

  it.each([
    'ab',
    'a'.repeat(33),
    'anton k',
    'антон',
    'anton.k',
    'anton-k',
    '',
    'a\nb',
  ])('rejects %j', (name) => {
    expect(USERNAME_PATTERN.test(name)).toBe(false);
  });

  describe('security: reserved names', () => {
    it.each([
      'admin',
      'ADMIN',
      'Support',
      'morse',
      'root',
      'me',
      'search',
      'security',
    ])('%s is reserved', (name) => {
      expect(isReservedUsername(name)).toBe(true);
    });

    it.each([
      'admin1',
      'admin_',
      '_admin',
      '__support__',
      'morse2026',
      'Admin_007',
    ])('look-alike %s is reserved too', (name) => {
      expect(isReservedUsername(name)).toBe(true);
    });

    it.each(['anton', 'administrator_fan', 'morsecode', 'supporter', 'rooted'])(
      '%s is free',
      (name) => {
        expect(isReservedUsername(name)).toBe(false);
      },
    );
  });
});
