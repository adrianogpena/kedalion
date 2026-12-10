import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { tool, validateArgs } from '../src';

const t = tool<null, z.ZodObject<{ text: z.ZodString; mode: z.ZodOptional<z.ZodEnum<{ a: 'a'; b: 'b' }>>; n: z.ZodOptional<z.ZodNumber> }>>({
  name: 'echo',
  title: 'Echo',
  description: 'Echo.',
  input: z.object({ text: z.string(), mode: z.enum(['a', 'b']).optional(), n: z.number().optional() }),
  annotations: { readOnlyHint: true },
  handler: () => '',
});

const cases: [string, unknown, string][] = [
  ['missing', {}, 'Missing argument: text'],
  ['missing on undefined args', undefined, 'Missing argument: text'],
  ['wrong type string', { text: 3 }, 'Argument text must be a string'],
  ['wrong type number', { text: 'x', n: 'y' }, 'Argument n must be a number'],
  ['enum', { text: 'x', mode: 'c' }, 'Argument mode must be one of: a, b'],
  ['unknown key', { text: 'x', maxrows: 1 }, 'Unknown argument maxrows. Valid: text, mode, n'],
  ['several joined', { text: 3, mode: 'c' }, 'Argument text must be a string; Argument mode must be one of: a, b'],
];

describe('validateArgs texts', () => {
  for (const [name, args, text] of cases) {
    test(name, () => {
      const r = validateArgs(t, args);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe('invalid_args');
        expect(r.message).toBe(text);
      }
    });
  }
});
