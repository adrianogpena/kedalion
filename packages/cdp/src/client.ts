import { createConnection } from "./connection";
import { wsTransport } from "./transport";

export interface CdpError extends Error {
  code: number | string;
}

export type CdpListener = (params: any, sessionId?: string) => void;

export interface CdpSession {
  send(method: string, params?: object): Promise<any>;
  /** `frame` names the child target (iframe, worker) an event came from; unset for the page itself. */
  on(event: string, cb: (params: any, frame?: string) => void): () => void;
}

export interface CdpClient {
  send(method: string, params?: object, sessionId?: string, timeoutMs?: number): Promise<any>;
  on(event: string, cb: CdpListener): () => void;
  onClose(cb: () => void): void;
  session(sessionId: string): CdpSession;
  close(): void;
}

export interface ConnectOptions {
  WebSocketImpl?: new (url: string) => WebSocket;
  /** Command timeout; default 60 s. */
  timeoutMs?: number;
}

export async function connectCdp(wsUrl: string, opts: ConnectOptions = {}): Promise<CdpClient> {
  const transport = await wsTransport(wsUrl, opts.WebSocketImpl);
  return createConnection(transport, opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs });
}
