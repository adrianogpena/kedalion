/**
 * What the data panels add to a text tab: toolbar actions, controls and the bottom slot.
 * Editor extensions per language come from `registerLanguageExtensions` of `@kedalion/editor`;
 * their `ctx` is an `ExtensionContext`.
 */
import type { Editor } from "../../../editor/src/editor";
import type { FileRef, TextBuffer } from "../types";

export interface TextFile {
  /** The base name; `untitled.<ext>` for a scratch tab. */
  name: string;
  /** A language id of `@kedalion/editor`; undefined is plain text. */
  language?: string;
  ref?: FileRef;
}

export interface ExtensionContext extends Record<string, unknown> {
  tabId: string;
  buffer: TextBuffer;
}

export interface TextAction {
  id: string;
  label: string;
  /** Sprite id without `i-`. */
  icon?: string;
  title?: string;
  primary?: boolean;
  /** A toggle and its state. */
  pressed?: boolean;
  disabled?: boolean;
  run(): void;
}

export interface TextContext {
  tabId: string;
  buffer: TextBuffer;
  editor: Editor;
  /** This feature's place under the editor; `open` shows or hides it. */
  bottom: { el: HTMLElement; open(on: boolean): void };
  /** Draws the toolbar again after `actions()` changed. */
  refresh(): void;
}

export interface TextFeatureHandle {
  actions?(): TextAction[];
  /** Fields shown before the actions, e.g. a connection list. */
  controls?: HTMLElement;
  destroy(): void;
}

/** Mounted while `matches` holds: a save-as or rename can change the answer. */
export interface TextFeature {
  id: string;
  matches(file: TextFile): boolean;
  mount(ctx: TextContext): TextFeatureHandle;
}
