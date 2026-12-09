export type ErrorKind = 'invalid' | 'forbidden' | 'notfound' | 'internal';

const STATUS: Record<ErrorKind, number> = {
  invalid: 400,
  forbidden: 403,
  notfound: 404,
  internal: 500,
};

export function statusOf(kind: ErrorKind): number {
  return STATUS[kind];
}

export type ErrorJson = {
  kind: ErrorKind;
  code: string;
  message: string;
  detail: unknown;
  params: Record<string, unknown>;
};

export class AppError extends Error {
  readonly kind: ErrorKind;
  readonly code: string;
  readonly detail: unknown;
  readonly params: Record<string, unknown>;

  constructor(
    kind: ErrorKind,
    code: string,
    message: string,
    detail?: unknown,
    params?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
    this.kind = kind;
    this.code = code;
    this.detail = detail ?? null;
    this.params = params ?? {};
  }

  get status(): number {
    return statusOf(this.kind);
  }

  toJSON(): ErrorJson {
    return {
      kind: this.kind,
      code: this.code,
      message: this.message,
      detail: this.detail,
      params: this.params,
    };
  }
}
