import { MAX_LINE_LENGTH } from './live-line';
import { MAX_OPS_PER_BATCH, parseConv, parseType } from './live.protocol';

const conv = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';
const valid = { conv, seq: 1, ops: [{ at: 0, insert: 'hi' }], cursor: 2 };

describe('parseConv', () => {
  it('accepts a conversation id', () => {
    expect(parseConv({ conv })).toEqual({ conv });
  });

  it.each([
    ['not an object', 'x'],
    ['null', null],
    ['an array', [conv]],
    ['not a UUID', { conv: 'abc' }],
    ['a number', { conv: 5 }],
    ['extra fields', { conv, user: 'someone' }],
  ])('refuses %s', (_name, raw) => {
    expect(parseConv(raw)).toBeNull();
  });
});

describe('parseType', () => {
  it('accepts a batch of inserts and deletes', () => {
    const raw = {
      conv,
      seq: 7,
      ops: [
        { at: 0, insert: 'a' },
        { at: 0, delete: 1 },
      ],
      cursor: 0,
    };
    expect(parseType(raw)).toEqual(raw);
  });

  it('accepts a cursor move with no edits', () => {
    expect(parseType({ ...valid, ops: [] })).toEqual({ ...valid, ops: [] });
  });

  describe('security: refuses malformed or hostile batches', () => {
    it.each([
      [
        'an author field (spoofing who typed)',
        { ...valid, author: 'victim-id' },
      ],
      ['unknown fields', { ...valid, extra: 1 }],
      ['seq 0', { ...valid, seq: 0 }],
      ['a negative seq', { ...valid, seq: -1 }],
      ['a fractional seq', { ...valid, seq: 1.5 }],
      ['a huge seq', { ...valid, seq: 2 ** 40 }],
      ['seq as a string', { ...valid, seq: '1' }],
      ['NaN cursor', { ...valid, cursor: Number.NaN }],
      ['a negative cursor', { ...valid, cursor: -1 }],
      [
        'a cursor past the longest line',
        { ...valid, cursor: MAX_LINE_LENGTH + 1 },
      ],
      ['ops not an array', { ...valid, ops: { 0: { at: 0, insert: 'a' } } }],
      [
        'too many ops',
        {
          ...valid,
          ops: Array(MAX_OPS_PER_BATCH + 1).fill({ at: 0, insert: 'a' }),
        },
      ],
      [
        'an op with both insert and delete',
        { ...valid, ops: [{ at: 0, insert: 'a', delete: 1 }] },
      ],
      ['an op with neither', { ...valid, ops: [{ at: 0 }] }],
      ['an empty insert', { ...valid, ops: [{ at: 0, insert: '' }] }],
      ['a non-string insert', { ...valid, ops: [{ at: 0, insert: ['a'] }] }],
      [
        'an oversized insert',
        { ...valid, ops: [{ at: 0, insert: 'a'.repeat(MAX_LINE_LENGTH + 1) }] },
      ],
      ['a zero-length delete', { ...valid, ops: [{ at: 0, delete: 0 }] }],
      ['a huge position', { ...valid, ops: [{ at: 1e9, insert: 'a' }] }],
      ['Infinity', { ...valid, ops: [{ at: Infinity, delete: 1 }] }],
      ['a null op', { ...valid, ops: [null] }],
      [
        'a class instance instead of a plain object',
        { ...valid, ops: [new Date()] },
      ],
    ])('%s', (_name, raw) => {
      expect(parseType(raw)).toBeNull();
    });

    it('ignores prototype tricks', () => {
      const raw = JSON.parse(
        `{"conv":"${conv}","seq":1,"ops":[],"cursor":0,"__proto__":{"author":"x"}}`,
      ) as unknown;
      expect(parseType(raw)).toBeNull();
    });
  });
});
