import {
  headlessOpenCommand,
  registerWindowsProtocol,
  registeredWindowsCommand,
  unregisterWindowsProtocol,
  type RegRunner,
} from "./win/protocol";

export { headlessOpenCommand };

export interface ProtocolOptions {
  scheme: string;
  name: string;
  /** Open command with `%1` for the URI; see `headlessOpenCommand`. */
  command: string;
  icon?: string;
  platform?: NodeJS.Platform;
  run?: RegRunner;
}

export interface Protocol {
  register(): Promise<void>;
  unregister(): Promise<void>;
  /** The registered open command, or null when absent. */
  registered(): Promise<string | null>;
}

/** Registers `<scheme>://` under HKCU on Windows; elsewhere every call is a no-op. */
export function createProtocol(opts: ProtocolOptions): Protocol {
  const win = (opts.platform ?? process.platform) === "win32";
  return {
    register: () => (win ? registerWindowsProtocol(opts) : Promise.resolve()),
    unregister: () => (win ? unregisterWindowsProtocol(opts.scheme, opts.run) : Promise.resolve()),
    registered: () => (win ? registeredWindowsCommand(opts.scheme, opts.run) : Promise.resolve(null)),
  };
}
