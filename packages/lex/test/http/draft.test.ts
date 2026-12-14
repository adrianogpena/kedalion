import { describe, expect, test } from 'bun:test';
import { draftToSpec, emptyDraft, timeoutFromSeconds } from '../../src/http/draft';
import { formatXml } from '../../src/http/format-xml';

const h = (name: string, value: string, enabled = true) => ({ name, value, enabled });

describe('draftToSpec', () => {
  test('drops disabled and unnamed headers and trims names', () => {
    const spec = draftToSpec({ ...emptyDraft(), url: 'http://x', headers: [h(' A ', '1'), h('B', '2', false), h('  ', '3')] });
    expect(spec.headers).toEqual([['A', '1']]);
  });

  test('omits the body for GET and HEAD, and an empty body', () => {
    expect(draftToSpec({ ...emptyDraft(), body: '{}' }).body).toBeUndefined();
    expect(draftToSpec({ ...emptyDraft(), method: 'HEAD', body: '{}' }).body).toBeUndefined();
    expect(draftToSpec({ ...emptyDraft(), method: 'POST' }).body).toBeUndefined();
  });

  test('adds Content-Type by body language once', () => {
    const post = { ...emptyDraft(), method: 'POST' as const };
    expect(draftToSpec({ ...post, body: '{}' }).headers).toEqual([['Content-Type', 'application/json']]);
    expect(draftToSpec({ ...post, body: '{}', headers: [h('content-type', 'text/x')] }).headers).toEqual([['content-type', 'text/x']]);
    expect(draftToSpec({ ...post, body: '<a/>', bodyLang: 'xml' }).headers).toEqual([['Content-Type', 'application/xml']]);
    expect(draftToSpec({ ...post, body: 'x', bodyLang: 'text' }).headers).toEqual([]);
  });

  test('maps form and multipart bodies to form fields, skipping blank names', () => {
    const form = [{ name: ' a ', value: '1' }, { name: ' ', value: '2' }];
    const spec = draftToSpec({ ...emptyDraft(), method: 'POST', body: 'raw', bodyLang: 'form', form });
    expect(spec.bodyKind).toBe('form');
    expect(spec.form).toEqual([['a', '1']]);
    expect(spec.body).toBeUndefined();
    expect(draftToSpec({ ...emptyDraft(), method: 'POST', bodyLang: 'multipart', form }).bodyKind).toBe('multipart');
    expect(draftToSpec({ ...emptyDraft(), bodyLang: 'form', form }).form).toBeUndefined();
  });

  test('sends auth unless an enabled Authorization header is set', () => {
    expect(draftToSpec(emptyDraft(), 'Bearer t').headers).toEqual([['Authorization', 'Bearer t']]);
    expect(draftToSpec({ ...emptyDraft(), headers: [h('authorization', 'Bearer h')] }, 'Bearer t').headers).toEqual([['authorization', 'Bearer h']]);
  });

  test('passes options through only when set', () => {
    expect(Object.keys(draftToSpec(emptyDraft()))).toEqual(['method', 'url', 'headers']);
    const spec = draftToSpec({ ...emptyDraft(), timeoutMs: 5000, insecure: true, followRedirects: false });
    expect(spec).toMatchObject({ timeoutMs: 5000, insecure: true, followRedirects: false });
  });
});

describe('timeoutFromSeconds', () => {
  test('rounds to whole seconds within the bounds', () => {
    expect(['1.0001', '0', '999', '', 'abc'].map(timeoutFromSeconds)).toEqual([1000, 1000, 300_000, undefined, undefined]);
  });
});

describe('formatXml', () => {
  test('indents nested elements and keeps text-only ones inline', () => {
    expect(formatXml('<?xml version="1.0"?><a><b>1</b><c x="1"/><d><e>  hi </e></d></a>')).toBe(
      ['<?xml version="1.0"?>', '<a>', '  <b>1</b>', '  <c x="1"/>', '  <d>', '    <e>hi</e>', '  </d>', '</a>'].join('\n'),
    );
  });

  test('rejects unbalanced tags', () => {
    expect(() => formatXml('<a><b></a>')).toThrow();
    expect(() => formatXml('<a>')).toThrow();
  });
});
