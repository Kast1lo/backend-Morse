import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Source files must not contain invisible or bidi-control characters: they can make code read
 * differently from how it runs ("Trojan Source", CVE-2021-42574). Tests that need such characters
 * write them as \u escapes.
 */
const HIDDEN = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;
const root = join(__dirname, '..', '..', '..');

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'generated' && entry.name !== 'node_modules')
        yield* sourceFiles(path);
    } else if (/\.(ts|json|prisma|sql)$/.test(entry.name)) {
      yield path;
    }
  }
}

describe('source hygiene', () => {
  it('no invisible or bidi-control characters in source files', () => {
    const offenders = [
      ...sourceFiles(join(root, 'src')),
      ...sourceFiles(join(root, 'test')),
      ...sourceFiles(join(root, 'prisma')),
    ]
      .filter((file) => HIDDEN.test(readFileSync(file, 'utf8')))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });
});
