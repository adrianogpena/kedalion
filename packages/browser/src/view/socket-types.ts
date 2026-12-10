/** The part of a Bun server socket the browser sockets use (fakes in tests). */
export interface SocketLike {
  data: unknown;
  send(data: string | Uint8Array): number;
  close(code?: number, reason?: string): void;
  getBufferedAmount(): number;
}

/** What a one-time ticket is bound to. */
export type TicketBinding = { kind: "stream" } | { kind: "devtools-page"; tab: string } | { kind: "devtools"; tab: string };
