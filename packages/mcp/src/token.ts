import { randomHex } from "@kedalion/core";

let token: string | undefined;

/** Generates a new per-start token (32 random bytes, hex); memory only. */
export function newMcpToken(): string {
  token = randomHex(32);
  return token;
}

export function mcpToken(): string {
  return token ?? newMcpToken();
}
