import { AppError } from './errors';

type Step = string | number;

function bad(path: string): AppError {
  return new AppError('invalid', 'badPath', `Invalid path: ${path}`, null, { path });
}

function parse(path: string): Step[] {
  let rest = path;
  if (rest === '$') return [];
  if (rest.startsWith('$.')) rest = rest.slice(2);
  else if (rest.startsWith('$[')) rest = rest.slice(1);
  else if (rest.startsWith('$')) throw bad(path);
  if (rest === '') throw bad(path);

  const steps: Step[] = [];
  let i = 0;
  let expectName = !rest.startsWith('[');
  while (i < rest.length) {
    const ch = rest[i];
    if (ch === '[') {
      if (expectName && steps.length > 0) throw bad(path);
      const end = rest.indexOf(']', i);
      if (end < 0) throw bad(path);
      const digits = rest.slice(i + 1, end);
      if (!/^\d+$/.test(digits)) throw bad(path);
      steps.push(Number(digits));
      i = end + 1;
      expectName = false;
      if (i < rest.length && rest[i] === '.') {
        i++;
        expectName = true;
        if (i >= rest.length) throw bad(path);
      }
    } else if (ch === '.' || ch === ']') {
      throw bad(path);
    } else {
      let j = i;
      while (j < rest.length && rest[j] !== '.' && rest[j] !== '[') {
        if (rest[j] === ']') throw bad(path);
        j++;
      }
      steps.push(rest.slice(i, j));
      i = j;
      expectName = false;
      if (i < rest.length && rest[i] === '.') {
        i++;
        expectName = true;
        if (i >= rest.length) throw bad(path);
      }
    }
  }
  if (expectName) throw bad(path);
  return steps;
}

export function select(value: unknown, path: string): unknown {
  let cur = value;
  for (const step of parse(path)) {
    if (cur === null || typeof cur !== 'object') return undefined;
    if (typeof step === 'number') {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[step];
    } else {
      if (Array.isArray(cur) || !Object.hasOwn(cur, step)) return undefined;
      cur = (cur as Record<string, unknown>)[step];
    }
  }
  return cur;
}
