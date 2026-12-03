import { applyOps, isAllowedText, isBoundary } from './live-line';
import type { Op } from './interfaces/live-line.interface';

const ok = (text: string) => ({ ok: true, text });

describe('applyOps', () => {
  it('types, erases and edits in the middle', () => {
    expect(applyOps('', [{ at: 0, insert: 'привет' }])).toEqual(ok('привет'));
    expect(applyOps('привет', [{ at: 6, insert: ', мир' }])).toEqual(
      ok('привет, мир'),
    );
    expect(applyOps('привет, мир', [{ at: 6, delete: 5 }])).toEqual(
      ok('привет'),
    );
    expect(applyOps('hllo', [{ at: 1, insert: 'e' }])).toEqual(ok('hello'));
  });

  it('applies a batch in order (positions refer to the text after the previous edit)', () => {
    const ops: Op[] = [
      { at: 0, insert: 'abc' },
      { at: 3, insert: 'def' },
      { at: 1, delete: 2 },
      { at: 0, insert: '>' },
    ];
    expect(applyOps('', ops)).toEqual(ok('>adef'));
  });

  it('an empty batch (cursor move only) changes nothing', () => {
    expect(applyOps('abc', [])).toEqual(ok('abc'));
  });

  it('keeps emoji, joined emoji and newlines', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    expect(applyOps('', [{ at: 0, insert: `hi ${family}\nbye` }])).toEqual(
      ok(`hi ${family}\nbye`),
    );
  });

  describe('refuses, changing nothing', () => {
    it.each([
      [
        'an insert past the end',
        'abc',
        [{ at: 4, insert: 'x' }],
        'out_of_range',
      ],
      ['a delete past the end', 'abc', [{ at: 1, delete: 3 }], 'out_of_range'],
      [
        'a later op out of range',
        'abc',
        [
          { at: 0, insert: 'x' },
          { at: 10, delete: 1 },
        ],
        'out_of_range',
      ],
      [
        'splitting an emoji by inserting',
        'a\u{1F600}b',
        [{ at: 2, insert: 'x' }],
        'splits_character',
      ],
      [
        'deleting half an emoji',
        'a\u{1F600}b',
        [{ at: 1, delete: 1 }],
        'splits_character',
      ],
      [
        'a lone surrogate',
        'abc',
        [{ at: 0, insert: '\uD83D' }],
        'forbidden_text',
      ],
    ] as [string, string, Op[], string][])('%s', (_name, text, ops, reason) => {
      expect(applyOps(text, ops)).toEqual({ ok: false, reason });
    });

    it('a line longer than the limit', () => {
      expect(applyOps('ab', [{ at: 2, insert: 'cd' }], 3)).toEqual({
        ok: false,
        reason: 'too_long',
      });
      expect(applyOps('ab', [{ at: 2, insert: 'c' }], 3)).toEqual(ok('abc'));
    });
  });

  describe('security: characters that could spoof or break displays', () => {
    it.each([
      ['right-to-left override', '\u202E'],
      ['left-to-right embedding', '\u202A'],
      ['first strong isolate', '\u2068'],
      ['null byte', '\u0000'],
      ['terminal escape', '\u001B[2J'],
      ['carriage return', '\r'],
      ['tab', '\t'],
      ['C1 control', '\u0085'],
      ['line separator', '\u2028'],
      ['BOM', '\uFEFF'],
    ])('refuses %s', (_name, char) => {
      expect(applyOps('', [{ at: 0, insert: `a${char}b` }])).toEqual({
        ok: false,
        reason: 'forbidden_text',
      });
    });

    it('allows zero-width joiners and left-to-right / right-to-left marks', () => {
      expect(isAllowedText('a\u200Db\u200Cc\u200Ed\u200Fe')).toBe(true);
    });
  });

  it('matches a plain-string reference on random edit sequences', () => {
    // Deterministic pseudo-random generator, so a failure can be reproduced.
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed % n;
    };
    const alphabet = ['a', 'б', ' ', '\n', '\u{1F600}', 'xyz'];

    for (let round = 0; round < 300; round++) {
      let expected = '';
      let actual = '';
      for (let step = 0; step < 30; step++) {
        // Only boundaries are valid positions: pick among them, like a real editor.
        const boundaries = [...Array(expected.length + 1).keys()].filter((i) =>
          isBoundary(expected, i),
        );
        const at = boundaries[rand(boundaries.length)];
        let op: Op;
        if (rand(3) > 0 || at === expected.length) {
          const insert = alphabet[rand(alphabet.length)];
          op = { at, insert };
          expected = expected.slice(0, at) + insert + expected.slice(at);
        } else {
          const ends = boundaries.filter((b) => b > at);
          const end = ends[rand(ends.length)];
          op = { at, delete: end - at };
          expected = expected.slice(0, at) + expected.slice(end);
        }
        const result = applyOps(actual, [op]);
        if (!result.ok)
          throw new Error(`round ${round} step ${step}: ${result.reason}`);
        actual = result.text;
      }
      expect(actual).toBe(expected);
    }
  });
});
