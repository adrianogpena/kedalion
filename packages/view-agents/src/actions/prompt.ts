import { agentsActionsStrings as S } from "@kedalion/strings";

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
