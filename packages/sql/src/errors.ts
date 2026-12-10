import { AppError } from "@kedalion/contract";

const LOGIN = /ORA-01017/;
const UNREACHABLE = /ORA-12514|ORA-12505|ORA-12541|ORA-12170|NJS-503|NJS-500|NJS-530|ECONNREFUSED|ETIMEDOUT|ENOTFOUND/;

/** The host of a connect string (`host:port/service`, `[v6]:port/service` or a descriptor). */
export function hostOf(connectString: string): string {
  return (
    /\(HOST=([^)]+)\)/i.exec(connectString)?.[1] ??
    /^\[([^\]]+)\]/.exec(connectString)?.[1] ??
    /^[^:/]*/.exec(connectString)![0]
  );
}

export interface ErrorCtx {
  connectString: string;
  password: string;
  /** The statement that failed, for the ` at position N` excerpt. */
  sql?: string;
}

/** Driver error to AppError; the password becomes `***` in every text. */
export function mapError(err: unknown, ctx: ErrorCtx): AppError {
  if (err instanceof AppError) return err;
  const scrub = (text: string) => (ctx.password ? text.split(ctx.password).join("***") : text);
  const e = err as { message?: unknown; code?: unknown; offset?: unknown };
  const message = scrub(String(e?.message ?? err));
  const raw = scrub(`${typeof e?.code === "string" ? `${e.code} ` : ""}${message}`);
  if (LOGIN.test(raw)) return new AppError("invalid", "dbLogin", "Login failed: wrong user or password.", message);
  if (UNREACHABLE.test(raw)) {
    const host = scrub(hostOf(ctx.connectString));
    return new AppError("invalid", "dbUnreachable", `The database at ${host} can't be reached.`, message, { host });
  }
  let first = message.split("\n")[0]!.trim() || "Database error.";
  if (typeof e?.offset === "number" && e.offset > 0 && ctx.sql !== undefined) {
    const excerpt = scrub(ctx.sql.slice(e.offset, e.offset + 20).replace(/\s+/g, " "));
    first += ` at position ${e.offset}: ...${excerpt}...`;
  }
  return new AppError("invalid", "dbError", first, message, { message: first });
}
