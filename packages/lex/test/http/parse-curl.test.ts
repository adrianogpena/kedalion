import { describe, expect, test } from 'bun:test';
import { parseCurl } from '../../src/http/parse-curl';

const BASH = String.raw`curl 'https://api.example.com/items?x=1' \
  -H 'accept: application/json' \
  -H 'authorization: Bearer abc' \
  -H 'content-type: application/json' \
  --data-raw '{"name":"a b","n":1}' \
  --compressed`;

const CMD = String.raw`curl ^"https://api.example.com/items?x=1^" ^
  -H ^"accept: application/json^" ^
  -H ^"authorization: Bearer abc^" ^
  -H ^"content-type: application/json^" ^
  --data-raw ^"^{^\^"name^\^":^\^"a b^\^",^\^"n^\^":1^}^" ^
  --compressed`;

describe('parseCurl', () => {
  test('bash and cmd copies of the same request give equal drafts', () => {
    const bash = parseCurl(BASH);
    const cmd = parseCurl(CMD);
    expect(cmd).toEqual(bash);
    expect(bash.draft).toEqual({
      method: 'POST',
      url: 'https://api.example.com/items?x=1',
      headers: [
        { name: 'accept', value: 'application/json', enabled: true },
        { name: 'content-type', value: 'application/json', enabled: true },
      ],
      body: '{"name":"a b","n":1}',
      authKind: 'bearer',
      bodyLang: 'json',
    });
    expect(bash.auth).toBe('Bearer abc');
    expect(bash.warnings).toEqual([]);
  });

  test('reads $-quoted strings with escapes', () => {
    const { draft } = parseCurl(String.raw`curl 'http://x' -X PUT --data-raw $'{"t":"a\nb","c":"ç","q":"it\'s"}'`);
    expect(draft.method).toBe('PUT');
    expect(draft.body).toBe(`{"t":"a\nb","c":"ç","q":"it's"}`);
  });

  test('-u becomes a Basic authorization', () => {
    const { auth, draft } = parseCurl('curl -u user:pa55 http://x');
    expect(auth).toBe(`Basic ${btoa('user:pa55')}`);
    expect(draft.headers).toEqual([]);
    expect(draft.method).toBe('GET');
  });

  test('-u and an Authorization header set authKind', () => {
    expect(parseCurl('curl -u user:pa55 http://x').draft.authKind).toBe('basic');
    const bearer = parseCurl("curl http://x -H 'Authorization: Bearer t0k'");
    expect(bearer.auth).toBe('Bearer t0k');
    expect(bearer.draft.authKind).toBe('bearer');
    expect(parseCurl("curl http://x -H 'Authorization: Digest x'").draft.authKind).toBeUndefined();
  });

  test('--data-urlencode name=value gives form rows', () => {
    const { draft } = parseCurl("curl http://x --data-urlencode 'q=a b&c' --data-urlencode 'n='");
    expect(draft.method).toBe('POST');
    expect(draft.bodyLang).toBe('form');
    expect(draft.body).toBe('');
    expect(draft.form).toEqual([{ name: 'q', value: 'a b&c' }, { name: 'n', value: '' }]);
  });

  test('-F gives multipart rows and skips file parts', () => {
    const { draft, warnings } = parseCurl("curl http://x -F 'a=1' --form 'b=x y' -F 'f=@pic.png' --form-string 'c=@lit'");
    expect(draft.method).toBe('POST');
    expect(draft.bodyLang).toBe('multipart');
    expect(draft.form).toEqual([{ name: 'a', value: '1' }, { name: 'b', value: 'x y' }, { name: 'c', value: '@lit' }]);
    expect(warnings).toEqual(['bodyFile:pic.png']);
  });

  test('--data-urlencode encodes values and joins with &', () => {
    const { draft } = parseCurl('curl http://x -d a=1 --data-urlencode "q=a b&c" --data-urlencode "x y"');
    expect(draft.method).toBe('POST');
    expect(draft.body).toBe('a=1&q=a%20b%26c&x%20y');
    expect(draft.bodyLang).toBe('text');
  });

  test('-G moves data to the query string', () => {
    const { draft } = parseCurl('curl -G http://x/p?a=1 -d b=2 -d c=3');
    expect(draft.method).toBe('GET');
    expect(draft.url).toBe('http://x/p?a=1&b=2&c=3');
    expect(draft.body).toBe('');
  });

  test('maps -k, -L, -m and the header shortcuts', () => {
    const { draft } = parseCurl('curl -skL -m 500 -A agent -e http://ref -b "a=1" http://x');
    expect(draft.insecure).toBe(true);
    expect(draft.followRedirects).toBe(true);
    expect(draft.timeoutMs).toBe(300_000);
    expect(draft.headers.map((h) => h.name)).toEqual(['User-Agent', 'Referer', 'Cookie']);
  });

  test('--json sets the body and the JSON headers', () => {
    const { draft } = parseCurl(`curl http://x --json '{"a":1}'`);
    expect(draft.method).toBe('POST');
    expect(draft.headers.map((h) => h.name)).toEqual(['Content-Type', 'Accept']);
    expect(draft.bodyLang).toBe('json');
  });

  test('warns about unknown flags and data files', () => {
    const { warnings } = parseCurl('curl http://x --foo -d @body.json');
    expect(warnings).toEqual(['unknownFlag:--foo', 'dataFile:@body.json']);
  });

  test('throws notCurl for other text', () => {
    expect(() => parseCurl('GET http://x')).toThrow('notCurl');
    expect(() => parseCurl('')).toThrow('notCurl');
  });
});

