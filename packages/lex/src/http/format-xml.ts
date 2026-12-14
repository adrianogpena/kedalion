const XML_TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![\s\S]*?>|<\/?[A-Za-z_][^>]*>|[^<]+|</g;

/**
 * Re-indents XML with two spaces. Text-only elements stay on one line and whitespace-only text between
 * tags is dropped; throws on unbalanced tags. Text nodes are trimmed, which is fine for data but not for mixed content.
 */
export function formatXml(source: string): string {
  const tokens = source.match(XML_TOKEN) ?? [];
  const lines: string[] = [];
  const open: string[] = [];
  const nameOf = (tag: string) => /^<\/?([^\s/>]+)/.exec(tag)![1]!;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const pad = '  '.repeat(open.length);
    if (tok === '<') throw new Error('Unexpected "<"');
    if (!tok.startsWith('<')) {
      const text = tok.trim();
      if (text) lines.push(pad + text);
    } else if (tok.startsWith('</')) {
      const name = nameOf(tok);
      if (open.pop() !== name) throw new Error(`Unexpected closing tag </${name}>`);
      lines.push('  '.repeat(open.length) + tok);
    } else if (/^<[A-Za-z_]/.test(tok) && !tok.endsWith('/>')) {
      const next = tokens[i + 1];
      const after = tokens[i + 2];
      if (next !== undefined && !next.startsWith('<') && after?.startsWith('</') && nameOf(after) === nameOf(tok)) {
        lines.push(pad + tok + next.trim() + after);
        i += 2;
      } else {
        open.push(nameOf(tok));
        lines.push(pad + tok);
      }
    } else {
      lines.push(pad + tok);
    }
  }
  if (open.length) throw new Error(`Unclosed tag <${open[open.length - 1]}>`);
  return lines.join('\n');
}

