import type { CustomContext } from "../../../ui/src/settings/row-extras";
import { browserSettingsStrings as S } from "@kedalion/strings";
import "../css/settings.css";

export interface Profile {
  name: string;
  members: string[];
}

const URL_RE = /^https?:\/\/\S+$/i;

/** Setting lines `Name = URL URL ...`, like the server's parser. */
export function parseProfiles(value: unknown): Profile[] {
  if (!Array.isArray(value)) return [];
  const out: Profile[] = [];
  for (const line of value) {
    if (typeof line !== "string") continue;
    const i = line.indexOf("=");
    if (i < 1) continue;
    const name = line.slice(0, i).trim();
    const members = line.slice(i + 1).split(/\s+/).filter((m) => URL_RE.test(m));
    if (name && members.length) out.push({ name, members });
  }
  return out;
}

export const profileLines = (profiles: Profile[]): string[] => profiles.filter((p) => p.members.length).map((p) => `${p.name} = ${p.members.join(" ")}`);

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function input(label: string, value = "", placeholder = ""): HTMLInputElement {
  const el = make("input", "nc-input");
  el.setAttribute("aria-label", label);
  el.value = value;
  el.placeholder = placeholder;
  el.spellcheck = false;
  el.autocomplete = "off";
  return el;
}

function button(text: string, label: string, icon?: "plus" | "trash"): HTMLButtonElement {
  const el = make("button", "nc-btn");
  el.type = "button";
  el.dataset.size = "sm";
  el.dataset.variant = "quiet";
  el.setAttribute("aria-label", label);
  el.title = label;
  if (icon) {
    el.setAttribute("data-icon", "");
    el.innerHTML = `<svg class="nc-icon" aria-hidden="true"><use href="#i-${icon}"/></svg>`;
  } else {
    el.textContent = text;
  }
  return el;
}

/** One collapsed row per profile (its name); open, one line per URL, each editable or removable, plus a field to add one. */
export function profilesControl() {
  const open = new Set<string>();
  return (host: HTMLElement, ctx: CustomContext): void => {
    host.closest(".nc-setrow")?.setAttribute("data-wide", "");
    const profiles = parseProfiles(ctx.value);
    const error = make("span", "nc-field-error br-set-profile-error");
    error.setAttribute("role", "alert");

    const save = async (next: Profile[]): Promise<void> => {
      try {
        await ctx.save(profileLines(next));
        error.textContent = "";
      } catch (e) {
        error.textContent = e instanceof Error ? e.message : String(e);
      }
    };
    const replace = (name: string, members: string[]): Promise<void> =>
      save(profiles.map((p) => (p.name === name ? { name, members } : p)));
    const validUrl = (v: string): boolean => {
      if (URL_RE.test(v)) return true;
      error.textContent = S.profileBadUrl;
      return false;
    };
    const takenBy = (url: string, except?: string): string | undefined => profiles.find((p) => p.name !== except && p.members.includes(url))?.name;

    const list = make("div", "br-set-profiles");
    for (const p of profiles) {
      const details = make("details", "nc-fold br-set-profile");
      details.dataset.profile = p.name;
      details.open = open.has(p.name);
      details.addEventListener("toggle", () => (details.open ? open.add(p.name) : open.delete(p.name)));
      const summary = make("summary");
      summary.innerHTML = '<svg class="nc-icon" aria-hidden="true"><use href="#i-chevron-right"/></svg>';
      summary.append(make("span", "br-set-profile-name", p.name), make("span", "nc-fold-note", S.profileUrls(p.members.length)));
      details.append(summary);

      const body = make("div", "nc-fold-body br-set-profile-body");
      for (const url of p.members) {
        const row = make("div", "br-set-profile-url");
        const field = input(S.profileUrl, url);
        field.addEventListener("change", () => {
          const v = field.value.trim();
          if (!v) return void replace(p.name, p.members.filter((m) => m !== url));
          if (v === url) return;
          if (!validUrl(v)) return;
          const other = takenBy(v, p.name);
          if (other) {
            error.textContent = S.profileTaken(v, other);
            return;
          }
          void replace(p.name, p.members.map((m) => (m === url ? v : m)));
        });
        const remove = button("", S.profileRemoveUrl(url), "trash");
        remove.addEventListener("click", () => void replace(p.name, p.members.filter((m) => m !== url)));
        row.append(field, remove);
        body.append(row);
      }
      const add = make("div", "br-set-profile-url");
      const addField = input(S.profileAddUrl, "", S.profileAddUrl);
      const addBtn = button("", S.profileAdd, "plus");
      const doAdd = (): void => {
        const v = addField.value.trim();
        if (!v || !validUrl(v)) return;
        const other = takenBy(v);
        if (other) {
          error.textContent = S.profileTaken(v, other);
          return;
        }
        if (p.members.includes(v)) return;
        void replace(p.name, [...p.members, v]);
      };
      addBtn.addEventListener("click", doAdd);
      addField.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          doAdd();
        }
      });
      add.append(addField, addBtn);
      const del = button(S.profileDelete, S.profileDeleteNamed(p.name), "trash");
      del.append(` ${S.profileDelete}`);
      del.removeAttribute("data-icon");
      del.addEventListener("click", () => void save(profiles.filter((q) => q.name !== p.name)));
      body.append(add, del);
      details.append(body);
      list.append(details);
    }

    const create = make("div", "br-set-profile-new");
    const nameField = input(S.profileName, "", S.profileName);
    const urlField = input(S.profileFirstUrl, "", S.profileFirstUrl);
    const createBtn = button("", S.profileCreate, "plus");
    const doCreate = (): void => {
      const name = nameField.value.trim();
      const url = urlField.value.trim();
      if (!name || name.includes("=") || name.length > 40) {
        error.textContent = S.profileBadName;
        return;
      }
      if (profiles.some((p) => p.name === name)) {
        error.textContent = S.profileExists(name);
        return;
      }
      if (!validUrl(url)) return;
      const other = takenBy(url);
      if (other) {
        error.textContent = S.profileTaken(url, other);
        return;
      }
      open.add(name);
      void save([...profiles, { name, members: [url] }]);
    };
    createBtn.addEventListener("click", doCreate);
    for (const f of [nameField, urlField]) {
      f.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          doCreate();
        }
      });
    }
    create.append(nameField, urlField, createBtn);
    host.replaceChildren(list, create, error);
  };
}
