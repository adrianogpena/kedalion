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

/** A page form with unsaved changes; the Settings screen asks before it leaves the page. */
export type DraftGuard = { dirty(): boolean; discard(): void };
const guards = new Set<DraftGuard>();
export const draftGuards = (): DraftGuard[] => [...guards];
export function registerDraftGuard(guard: DraftGuard): () => void {
  guards.add(guard);
  return () => void guards.delete(guard);
}

export const registerView = viewReg.register;
let recording: CommandDef[] | undefined;
const declared = signal<CommandDef[]>([]);
/** Commands of views that are not mounted yet: inert copies with the same id, title, scope and keys, for the Keybindings page. */
export const declaredCommands: Signal<CommandDef[]> = declared;

export function registerCommand(def: CommandDef): () => void {
  if (recording) {
    recording.push(def);
    return () => {};
  }
  return commandReg.register(def);
}

/** Runs `build` with registerCommand recording instead of registering, and keeps the result as declared commands. Returns the removal. */
export function declareCommands(build: () => void): () => void {
  const outer = recording;
  const got: CommandDef[] = [];
  recording = got;
  try {
    build();
  } catch {
    // keep what was recorded before the failure
  } finally {
    recording = outer;
  }
  const stubs = got.map((d): CommandDef => ({ ...d, run: () => undefined }));
  declared.set([...declared.get().filter((d) => !got.some((g) => g.id === d.id)), ...stubs]);
  return () => declared.set(declared.get().filter((d) => !stubs.includes(d)));
}
export const registerSettingsPage = pageReg.register;
