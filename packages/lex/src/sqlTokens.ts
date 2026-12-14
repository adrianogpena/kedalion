import { tokenize as lexTokens, type Token as LexToken } from './tokens';

export type TokenKind =
  | 'keyword'
  | 'identifier'
  | 'quotedIdentifier'
  | 'string'
  | 'qquote'
  | 'number'
  | 'operator'
  | 'punctuation'
  | 'bind'
  | 'lineComment'
  | 'blockComment'
  | 'whitespace'
  | 'newline'
  | 'slash';

export interface Token {
  kind: TokenKind;
  from: number;
  to: number;
  text: string;
}

/** Words the editor tooling treats as keywords: the SQL and PL/SQL dialect, wider than the reserved words of `KEYWORDS`. */
export const SQL_KEYWORDS: ReadonlySet<string> = new Set(
  `absolute abort accept access action add after all allocate alter and any are arraylen as asc assert assertion assign at
attributes audit authorization avg base_table before begin between binary_integer body both breadth by call cascade cascaded
case cast catalog char_base check close cluster clusters colauth collate collation column comment commit compress condition
connect connected connection constant constraint constraints constructor continue corresponding count crash create cross cube
current current_date current_default_transform_group current_path current_role current_time current_timestamp
current_transform_group_for_type current_user currval cursor cycle data data_base database day dba deallocate debugoff debugon
dec declare default deferrable deferred definition delay delete depth deref desc describe descriptor deterministic diagnostics
digits disconnect dispose distinct do domain drop dynamic each else elseif elsif enable end end-exec entry equals escape except
exception exception_init exchange exclusive exec execute exists exit external fast fetch file first for force foreign form found
free from full function general generic get global go goto grant group grouping handle having hold hour identified identity if
immediate in increment index indexes indicator initial initially initrans inner inout input insert interface intersect into is
isolation join key language last lateral leading leave left level library like limit limited local localtime localtimestamp
locator lock log logging loop map master match maxextents maxtrans member method minextents minus minute mislabel mode modifies
modify module month multiset names natural nesting new next no noaudit nocompress nologging none noparallel not nowait
number_base of off offline old on online only open option or order ordinality out outer output overlaps package pad parallel
parameter partial partition path pctfree pctincrease pctused pls_integer positive positiven pragma prepare preserve primary
prior private privileges procedure public raise range raw read reads rebuild record recursive redo ref references referencing
refresh relative release rename repeat replace resignal resource restrict result return returning returns reverse revoke right
role rollback rollup routine row rowid rowlabel rownum rows run savepoint schema scroll search second section segment select
separate session session_user set sets share signal similar size snapshot some space specific specifictype split sql
sqlexception sqlstate sqlwarning start state statement static storage subtype successful synonym system_user tabauth table
tables tablespace task temporary terminate then timezone_hour timezone_minute to trailing transaction translation treat trigger
truncate type under undo union unique unlimited unnest unrecoverable until unusable update usage use user using validate value
values variable view views when whenever where while with without work write year zone`
    .split(/\s+/)
    .filter(Boolean),
);

/** True when the character at `i` is alone on its line. */
function isOwnLine(sql: string, i: number): boolean {
  for (let j = i - 1; j >= 0 && sql[j] !== '\n'; j--) if (!/\s/.test(sql[j]!)) return false;
  for (let j = i + 1; j < sql.length && sql[j] !== '\n'; j++) if (!/\s/.test(sql[j]!)) return false;
  return true;
}

function kindOf(sql: string, t: LexToken): TokenKind {
  switch (t.kind) {
    case 'keyword':
    case 'identifier':
      return SQL_KEYWORDS.has(t.text.toLowerCase()) ? 'keyword' : 'identifier';
    case 'string':
      return /^n?q'/i.test(t.text) ? 'qquote' : 'string';
    case 'comment':
      return t.text.startsWith('--') ? 'lineComment' : 'blockComment';
    case 'operator':
      if (t.text === '/' && isOwnLine(sql, t.start)) return 'slash';
      return '[]{}'.includes(t.text) ? 'punctuation' : 'operator';
    default:
      return t.kind;
  }
}

/** The tokens of `tokenize` as the editor tooling reads them: line breaks, comment styles, q-quotes and the lone `/` are their own kinds. */
export function sqlTokenize(sql: string): Token[] {
  const out: Token[] = [];
  let pos = 0;
  const push = (kind: TokenKind, to: number): void => {
    out.push({ kind, from: pos, to, text: sql.slice(pos, to) });
    pos = to;
  };
  for (const t of lexTokens(sql)) {
    if (t.kind === 'whitespace') {
      for (const [piece] of sql.slice(pos, t.end).matchAll(/\r?\n|(?:[^\r\n]|\r(?!\n))+/g)) {
        push(piece.endsWith('\n') ? 'newline' : 'whitespace', pos + piece.length);
      }
      continue;
    }
    const kind = kindOf(sql, t);
    push(kind, kind === 'lineComment' && t.text.endsWith('\r') && sql[t.end] === '\n' ? t.end - 1 : t.end);
  }
  return out;
}
