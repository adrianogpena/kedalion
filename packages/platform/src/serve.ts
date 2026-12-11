export interface ServeOptions<T = undefined> {
  port: number;
  fetch: (req: Request, server: Bun.Server<T>) => Response | undefined | Promise<Response | undefined>;
  websocket?: Bun.WebSocketHandler<T>;
  /** Seconds a connection may stay idle; 0 = never (long-lived sockets and streams). Bun's default when omitted. */
  idleTimeout?: number;
}

/** `Bun.serve` bound to 127.0.0.1 only. */
export function serve<T = undefined>(opts: ServeOptions<T>): Bun.Server<T> {
  return Bun.serve<T>({
    hostname: "127.0.0.1",
    port: opts.port,
    fetch: opts.fetch,
    websocket: opts.websocket ?? ({ message() {} } as Bun.WebSocketHandler<T>),
    ...(opts.idleTimeout === undefined ? {} : { idleTimeout: opts.idleTimeout }),
  } as Bun.Serve.Options<T>);
}
