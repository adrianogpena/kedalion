import type { Token } from './tokens';

export const BUILTIN_FUNCTIONS: ReadonlySet<string> = new Set(
  `ABS ACOS ADD_MONTHS ASCII ASCIISTR ASIN ATAN ATAN2 AVG BIN_TO_NUM BITAND CARDINALITY CAST CEIL CHARTOROWID CHR COALESCE COLLECT
COMPOSE CONCAT CONVERT CORR COS COSH COUNT COVAR_POP COVAR_SAMP CUME_DIST CURRENT_DATE CURRENT_TIMESTAMP DBTIMEZONE DECODE DECOMPOSE
DENSE_RANK DUMP EMPTY_BLOB EMPTY_CLOB EXP EXTRACT FIRST FIRST_VALUE FLOOR FROM_TZ GREATEST GROUPING GROUPING_ID HEXTORAW INITCAP INSTR
INSTRB INSTRC ISNULL JSON_ARRAY JSON_ARRAYAGG JSON_EXISTS JSON_OBJECT JSON_OBJECTAGG JSON_QUERY JSON_TABLE JSON_VALUE LAG LAST LAST_DAY
LAST_VALUE LEAD LEAST LENGTH LENGTHB LISTAGG LN LNNVL LOCALTIMESTAMP LOG LOWER LPAD LTRIM MAX MEDIAN MIN MOD MONTHS_BETWEEN NANVL
NCHR NEW_TIME NEXT_DAY NLS_CHARSET_ID NLS_CHARSET_NAME NLS_INITCAP NLS_LOWER NLS_UPPER NLSSORT NTILE NULLIF NUMTODSINTERVAL
NUMTOYMINTERVAL NVL NVL2 ORA_HASH PERCENT_RANK PERCENTILE_CONT PERCENTILE_DISC POWER RANK RATIO_TO_REPORT RAWTOHEX RAWTONHEX REGEXP_COUNT
REGEXP_INSTR REGEXP_REPLACE REGEXP_SUBSTR REMAINDER REPLACE ROUND ROW_NUMBER ROWIDTOCHAR ROWIDTONCHAR RPAD RTRIM SESSIONTIMEZONE SIGN
SIN SINH SOUNDEX SQRT STDDEV STDDEV_POP STDDEV_SAMP SUBSTR SUBSTRB SUBSTRC SUM SYS_CONTEXT SYS_GUID SYSDATE SYSTIMESTAMP TAN TANH
TO_BINARY_DOUBLE TO_BINARY_FLOAT TO_BLOB TO_CHAR TO_CLOB TO_DATE TO_DSINTERVAL TO_LOB TO_MULTI_BYTE TO_NCHAR TO_NCLOB TO_NUMBER
TO_SINGLE_BYTE TO_TIMESTAMP TO_TIMESTAMP_TZ TO_YMINTERVAL TRANSLATE TREAT TRIM TRUNC TZ_OFFSET UID UNISTR UPPER USER USERENV VAR_POP
VAR_SAMP VARIANCE VSIZE XMLAGG XMLCAST XMLELEMENT XMLFOREST XMLQUERY XMLSERIALIZE XMLTABLE`
    .split(/\s+/)
    .filter(Boolean),
);

const NOT_CALL_BEFORE = new Set(['into', 'from', 'join', 'update', 'on', 'table', 'view', 'index', 'type', 'function', 'procedure', 'package', 'trigger']);

function unquote(t: Token): string {
  return t.kind === 'quotedIdentifier' ? t.text.slice(1, -1) : t.text.toUpperCase();
}

const significant = (tokens: Token[]): Token[] => tokens.filter((t) => t.kind !== 'whitespace' && t.kind !== 'comment');

/**
 * Names (upper-cased, qualified parts joined with ".") of every `name(` in the token list.
 * Identifiers after INTO/FROM/JOIN/UPDATE/ON/TABLE/... followed by `(` are column lists, not calls.
 */
export function functionCalls(tokens: Token[]): string[] {
  const sig = significant(tokens);
  const calls: string[] = [];
  for (let i = 0; i < sig.length; i++) {
    const t = sig[i]!;
    if ((t.kind !== 'identifier' && t.kind !== 'quotedIdentifier') || sig[i + 1]?.text !== '(') continue;
    const parts = [unquote(t)];
    let j = i - 1;
    while (j >= 1 && sig[j]!.text === '.' && (sig[j - 1]!.kind === 'identifier' || sig[j - 1]!.kind === 'quotedIdentifier')) {
      parts.unshift(unquote(sig[j - 1]!));
      j -= 2;
    }
    const prev = sig[j];
    if (prev?.kind === 'keyword' && NOT_CALL_BEFORE.has(prev.text.toLowerCase())) continue;
    calls.push(parts.join('.'));
  }
  return calls;
}

/** Calls that are not Oracle built-ins (the statement may run user code). */
export function nonBuiltinCalls(tokens: Token[]): string[] {
  return functionCalls(tokens).filter((c) => !BUILTIN_FUNCTIONS.has(c));
}
