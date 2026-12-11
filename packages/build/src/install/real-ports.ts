import { createProtocol } from "@kedalion/platform/protocol";
import { deleteKey, deleteValue, getValue, keyExists, setValue } from "@kedalion/platform/win/registry";
import { createShortcut } from "@kedalion/platform/win/shortcut";
import type { InstallPorts } from "./ports";

/** The ports that touch the real registry and shell; only the entry scripts use them. */
export function realPorts(): InstallPorts {
  const protocol = (command: string, icon?: string) =>
    createProtocol({ scheme: "kedalion", name: "Kedalion", command, ...(icon ? { icon } : {}) });
  return {
    registry: {
      getValue: (key, name) => getValue(key, name),
      setValue: (key, name, data) => setValue(key, name, data),
      deleteValue: (key, name) => deleteValue(key, name),
      keyExists: (key) => keyExists(key),
      deleteKey: (key) => deleteKey(key),
    },
    protocol: {
      registered: () => protocol("").registered(),
      register: (command, icon) => protocol(command, icon).register(),
      unregister: () => protocol("").unregister(),
    },
    writeShortcut: createShortcut,
  };
}
