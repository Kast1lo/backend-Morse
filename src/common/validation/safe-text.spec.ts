import { hasUnsafeCharacters, trimToNull } from './safe-text';

describe('safe text', () => {
  it.each(['Антон', 'Anton K.', '🦊 Fox', 'O’Brien', '日本語', 'مرحبا'])(
    'allows %s',
    (text) => {
      expect(hasUnsafeCharacters(text)).toBe(false);
    },
  );

  describe('security', () => {
    it.each([
      ['right-to-left override', 'admin\u202Egnp.exe'],
      ['left-to-right override', '\u202Danton'],
      ['bidi isolate', 'a\u2066b\u2069'],
      ['zero-width space', 'ad\u200Bmin'],
      ['zero-width joiner', 'ad\u200Dmin'],
      ['byte order mark', '\uFEFFanton'],
      ['word joiner', 'an\u2060ton'],
      ['null byte', 'anton\u0000'],
      ['escape', '\u001B[31mred'],
      ['C1 control', 'a\u0085b'],
      ['tab', 'a\tb'],
    ])('rejects %s', (_name, text) => {
      expect(hasUnsafeCharacters(text)).toBe(true);
      expect(hasUnsafeCharacters(text, { multiline: true })).toBe(true);
    });

    it('rejects newlines in single-line fields only', () => {
      expect(hasUnsafeCharacters('line\nline')).toBe(true);
      expect(hasUnsafeCharacters('line\nline', { multiline: true })).toBe(
        false,
      );
      expect(hasUnsafeCharacters('line\r\nline', { multiline: true })).toBe(
        true,
      );
    });
  });

  it('trimToNull trims and turns empty strings into null', () => {
    expect(trimToNull({ value: '  Anton ' })).toBe('Anton');
    expect(trimToNull({ value: '   ' })).toBeNull();
    expect(trimToNull({ value: null })).toBeNull();
    expect(trimToNull({ value: 5 })).toBe(5);
    expect(trimToNull({ value: 'a\r\nb' })).toBe('a\nb');
  });
});
