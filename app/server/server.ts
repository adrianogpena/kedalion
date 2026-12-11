// g5: the HTTP and WebSocket listener: core `createServer` + platform `serve`, the socket mux, pages and static files.
// Spec: app.md L148-157 (server rules), L178-195 (control topics), L197-208 (token, Origin, static), L210-212 (confirm);
// lifecycle.md L19 (503 before the window step); redesign.md L81-85 (transport, threat model).
import { notImplemented, type App, type AppServer } from "./types";

export function createAppServer(_app: App): AppServer {
  return notImplemented("g5");
}
