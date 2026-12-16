import type { ShortcutSpec } from "@kedalion/platform/win/shortcut";

/** String values in the registry; `name` null is the key's default value. */
export interface RegistryPort {
  getValue(key: string, name: string | null): Promise<string | null>;
  setValue(key: string, name: string | null, data: string): Promise<void>;
  deleteValue(key: string, name: string): Promise<void>;
  keyExists(key: string): Promise<boolean>;
  deleteKey(key: string): Promise<void>;
}

/** The `kedalion://` key. */
export interface ProtocolPort {
  registered(): Promise<string | null>;
  register(command: string, icon?: string): Promise<void>;
  unregister(): Promise<void>;
}

export interface InstallPorts {
  registry: RegistryPort;
  protocol: ProtocolPort;
  writeShortcut(spec: ShortcutSpec): void;
}

export const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const RUN_VALUE = "Kedalion";
export const AUMID = "Kedalion.Notifications";
export const AUMID_KEY = `HKCU\\Software\\Classes\\AppUserModelId\\${AUMID}`;
/** The icon the install gives the `kedalion://` key; the old app's registration may have none. */
export const PROTOCOL_ICON_KEY = "HKCU\\Software\\Classes\\kedalion\\DefaultIcon";
export const SHORTCUT_FILE = "Kedalion.lnk";
/** Names the old app's shortcuts may have had besides the new one's name. */
export const OLD_SHORTCUT_FILES = ["DeckBuilder.lnk", "deckbase.lnk"];
