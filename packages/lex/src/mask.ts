const VALUE = String.raw`"[^"]*"|'(?:[^']|'')*'|[^\s;,)'"]+`;
const IDENTIFIED = new RegExp(String.raw`(\bidentified\s+by\s+(?:values\s+)?)(?:${VALUE})`, 'gi');
const REPLACE = new RegExp(String.raw`(\breplace\s+)(?:${VALUE})`, 'gi');
const CONNECT = new RegExp(String.raw`(\b(?:connect|conn)\s+[^\s/@]+/)(?:"[^"]*"|[^\s@]*)`, 'gi');

/** The statement with passwords replaced by `***`: `identified by`, the old password of `alter user`, `connect user/password`. */
export function maskSql(sql: string): string {
  let out = sql.replace(IDENTIFIED, '$1***').replace(CONNECT, '$1***');
  if (/^\s*alter\s+user\b/i.test(out)) out = out.replace(REPLACE, '$1***');
  return out;
}
