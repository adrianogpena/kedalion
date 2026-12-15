import { agentsActionsStrings as S } from "@kedalion/strings";

export interface Choice {
  value: string;
  label: string;
}

/** A small list picker: arrows move, Enter or click picks, Esc cancels. Resolves with the value, or null when cancelled. */
export function pickChoice(title: string, choices: Choice[], current = 0): Promise<string | null> {
  return new Promise((resolve) => {
    const box = document.createElement("div");
    box.className = "ag-prompt";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", title);
    const form = document.createElement("div");
    const head = document.createElement("div");
    head.textContent = title;
    const list = document.createElement("div");
    list.className = "ag-pick";
    list.setAttribute("role", "listbox");
    list.tabIndex = 0;
    let at = Math.min(Math.max(current, 0), choices.length - 1);
    const rows = choices.map((c) => {
      const r = document.createElement("div");
      r.className = "ag-pick-row";
      r.setAttribute("role", "option");
      r.textContent = c.label;
      r.addEventListener("click", () => done(c.value));
      list.append(r);
      return r;
    });
    const paint = (): void => rows.forEach((r, i) => r.setAttribute("aria-selected", String(i === at)));
    form.append(head, list);
    box.append(form);
    const prev = document.activeElement as HTMLElement | null;
    const done = (v: string | null): void => {
      box.remove();
      prev?.focus?.();
      resolve(v);
    };
    box.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        done(null);
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        at = (at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
        paint();
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const c = choices[at];
        done(c ? c.value : null);
      }
    });
    paint();
    document.body.append(box);
    list.focus();
  });
}

/** A small text prompt (the shared confirm has no text field). Resolves with the text, or null when cancelled. */
export function promptText(title: string, value = ""): Promise<string | null> {
  return new Promise((resolve) => {
    const box = document.createElement("div");
    box.className = "ag-prompt";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", title);
    const form = document.createElement("form");
    const label = document.createElement("label");
    label.textContent = title;
    const input = document.createElement("input");
    input.type = "text";
    input.className = "nc-input";
    input.value = value;
    label.append(input);
    const row = document.createElement("div");
    row.className = "ag-prompt-row";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "nc-btn";
    cancel.textContent = S.cancel;
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.className = "nc-btn";
    ok.setAttribute("data-variant", "primary");
    ok.textContent = S.save;
    row.append(cancel, ok);
    form.append(label, row);
    box.append(form);
    const prev = document.activeElement as HTMLElement | null;
    const done = (v: string | null): void => {
      box.remove();
      prev?.focus?.();
      resolve(v);
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      done(input.value);
    });
    cancel.addEventListener("click", () => done(null));
    box.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        done(null);
      }
    });
    document.body.append(box);
    input.focus();
    input.select();
  });
}
