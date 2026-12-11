import { signal, type Signal } from "./signal";

export type ViewDef = { id: string; title: string; icon: string; mount(el: HTMLElement): () => void };
export type CommandDef = {
  id: string;
  title: string;
  scope: "global" | string;
  keys?: string[];
  run: () => unknown;
  when?: () => boolean;
};
export type SettingsPageDef = {
  id: string;
  title: string;
  parent?: string;
  keys?: string[];
  mount?(el: HTMLElement): () => void;
};

function registry<T extends { id: string }>(): { list: Signal<T[]>; register(def: T): () => void } {
  const list = signal<T[]>([]);
  return {
    list,
    register(def) {
      list.set([...list.get().filter((d) => d.id !== def.id), def]);
      return () => {
        if (list.get().includes(def)) list.set(list.get().filter((d) => d !== def));
      };
    },
  };
}

const viewReg = registry<ViewDef>();
const commandReg = registry<CommandDef>();
const pageReg = registry<SettingsPageDef>();

export const views: Signal<ViewDef[]> = viewReg.list;
export const commands: Signal<CommandDef[]> = commandReg.list;
export const settingsPages: Signal<SettingsPageDef[]> = pageReg.list;

export const registerView = viewReg.register;
export const registerCommand = commandReg.register;
export const registerSettingsPage = pageReg.register;
