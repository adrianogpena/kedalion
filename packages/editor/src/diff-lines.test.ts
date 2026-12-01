import { expect, test } from 'bun:test';
import { Chunk } from '@codemirror/merge';
import { Text } from '@codemirror/state';
import { alignWhitespace, chunkAt, lineStats, stepChunk } from './diff-lines';

const doc = (s: string) => Text.of(s.split('\n'));
const chunksOf = (a: string, b: string) => Chunk.build(doc(a), doc(b));

test('alignWhitespace hides indentation-only changes and keeps real ones', () => {
  const original = 'if (x) {\ny();\n}\nold();';
  const modified = 'if (x) {\n    y();\n}\nnew();';
  expect(alignWhitespace(original, modified)).toBe('if (x) {\n    y();\n}\nold();');
  expect(chunksOf(alignWhitespace(original, modified), modified)).toHaveLength(1);
});

test('alignWhitespace keeps added and removed lines', () => {
  expect(alignWhitespace('a\n  b\nc', 'a\nx\nb')).toBe('a\nb\nc');
  expect(alignWhitespace('a\r\n\tb', 'a\n    b')).toBe('a\n    b');
});

test('lineStats counts the lines of each side', () => {
  const a = 'a\nb\nc\nd\ne\nf\n';
  const b = 'a\nB\nc\nd\ne\nf\ng\nh\n';
  expect(lineStats(doc(a), doc(b), chunksOf(a, b))).toEqual({ added: 3, removed: 1 });
});

test('stepChunk and chunkAt walk the blocks and wrap around', () => {
  const a = '1\n2\n3\n4\n5\n6\n7';
  const b = '1\nX\n3\n4\n5\nY\n7';
  const chunks = chunksOf(a, b);
  const [first, second] = [chunks[0]!.fromB, chunks[1]!.fromB];
  expect(chunkAt(chunks, 0, b.length)).toBe(-1);
  expect(chunkAt(chunks, second, b.length)).toBe(1);
  expect(stepChunk(chunks, 0, b.length, 1)).toBe(0);
  expect(stepChunk(chunks, first, b.length, 1)).toBe(1);
  expect(stepChunk(chunks, second, b.length, 1)).toBe(0);
  expect(stepChunk(chunks, second, b.length, -1)).toBe(0);
  expect(stepChunk(chunks, first, b.length, -1)).toBe(1);
  expect(stepChunk([], 0, 0, 1)).toBe(-1);
});
