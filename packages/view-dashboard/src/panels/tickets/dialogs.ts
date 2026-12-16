import { config } from "../../../../ui/src/core/config";
import { dashboardTicketsStrings as S } from "@kedalion/strings";
import { btn, dialog, field, form, h } from "./dom";
import { parseAliases, podId, type LinkPod, type Ticket } from "./model";

export type Act = (action: string, payload?: unknown, source?: string) => Promise<unknown>;

const input = (id: string, attrs: Record<string, string> = {}): HTMLInputElement => h("input", { class: "nc-input", id, autocomplete: "off", ...attrs });

/** `dashboard.tickets.referencePattern` / `referenceLabel` as the settings have them: no pattern hides the field. */
export function referenceSetting(): { on: boolean; label: string } {
  const t = (config.get() as { dashboard?: { tickets?: { referencePattern?: unknown; referenceLabel?: unknown } } }).dashboard?.tickets;
  return { on: !!t?.referencePattern, label: String(t?.referenceLabel || S.refLabel) };
}

/** Add by key; the board's server errors stay inside the dialog. */
export function addTicketDialog(act: Act, done: () => void): void {
  const { on: hasReference, label: referenceLabel } = referenceSetting();
  const key = input("tk-key", { placeholder: "PRJ-1234" });
  const desc = input("tk-d", { maxlength: "5000" });
  const ref = input("tk-ref", { placeholder: S.referencePlaceholder });
  const fields = [field("tk-key", S.keyLabel, key, S.keyHint), field("tk-d", S.descriptionLabel, desc)];
  if (hasReference) fields.push(field("tk-ref", referenceLabel, ref));
  form(S.addTitle, S.add, fields, async () => {
    await act("add", { key: key.value.trim(), description: desc.value.trim(), ...(hasReference ? { reference: ref.value.trim() } : {}) });
    done();
  });
  key.focus();
}

export function editTicketDialog(t: Ticket, act: Act, done: (reply: unknown) => void): void {
  const desc = input("e-d", { maxlength: "5000", value: t.description });
  const aliases = input("e-a", { value: t.aliases.join(", ") });
  const { on: hasReference, label: referenceLabel } = referenceSetting();
  const ref = input("e-r", { value: t.reference ?? "", placeholder: S.referencePlaceholder });
  const fields = [field("e-d", S.descriptionLabel, desc)];
  if (hasReference) fields.push(field("e-r", referenceLabel, ref));
  fields.push(field("e-a", S.aliasesLabel, aliases, S.aliasesHint));
  form(S.editTitle(t.key), S.save, fields, async () => {
    done(await act("update", { id: t.id, description: desc.value.trim().slice(0, 5000), aliases: parseAliases(aliases.value), ...(hasReference ? { reference: ref.value.trim() } : {}) }));
  });
}

/** Tick pods to link by hand: each change is sent as a `link-pod`. */
export function linkPodsDialog(t: Ticket, pods: readonly LinkPod[], act: Act, done: (podLinks: string[]) => void): void {
  const ids = [...new Set(pods.map(podId))];
  const checked = new Set(t.podLinks);
  const boxes = ids.map((id) => {
    const cb = h("input", { type: "checkbox", "data-pid": id });
    cb.checked = checked.has(id);
    return { id, cb, row: h("label", { class: "nc-check" }, cb, h("span", { class: "tk-mono" }, id)) };
  });
  form(
    S.linkPodsTitle(t.key),
    S.save,
    [h("p", { class: "tk-faint" }, S.linkPodsHint), h("div", { class: "tk-checks" }, ...boxes.map((b) => b.row))],
    async () => {
      const next = new Set(checked);
      for (const b of boxes) {
        if (b.cb.checked === checked.has(b.id)) continue;
        await act("link-pod", { id: t.id, pod: b.id, linked: b.cb.checked });
        if (b.cb.checked) next.add(b.id);
        else next.delete(b.id);
      }
      done([...next]);
    },
  );
}

export function aliasDialog(key: string, tickets: readonly Ticket[], act: Act, done: () => void): void {
  const sel = h("select", { class: "nc-input", id: "al-t" });
  for (const t of tickets) sel.append(h("option", { value: t.id }, `${t.key} ${t.description}`.trim()));
  form(S.aliasTitle(key), S.link, [field("al-t", S.aliasTarget, sel)], async () => {
    if (!sel.value) return S.failed;
    await act("link-key", { id: sel.value, key });
    done();
  });
}

export function ignoredDialog(ignored: readonly string[], act: Act, done: () => void): void {
  const d = dialog(S.ignoredTitle);
  const list = h("ul", { class: "nc-mrows" });
  const err = h("p", { class: "tk-err", role: "alert" });
  const left = new Set(ignored);
  const draw = (): void => {
    list.replaceChildren();
    if (!left.size) list.append(h("li", {}, S.nothingIgnored));
    for (const k of left) {
      const b = btn(S.restore, { "data-restore": k }, () => {
        void act("unignore", { key: k })
          .then(() => {
            left.delete(k);
            draw();
            done();
          })
          .catch((e: unknown) => void (err.textContent = e instanceof Error ? e.message : S.failed));
      });
      list.append(h("li", { class: "tk-unl-row" }, h("b", { class: "tk-mono" }, k), h("span", { class: "tk-end" }, b)));
    }
  };
  draw();
  d.body.append(list, err);
  d.foot.append(btn(S.close, { "data-variant": "quiet" }, () => d.close()));
}

export function trackDialog(act: Act, done: () => void): void {
  const ref = input("tr-in", { placeholder: "acme/core-api#1410" });
  form(S.trackTitle, S.trackButton, [field("tr-in", S.trackLabel, ref)], async () => {
    const v = ref.value.trim();
    if (!/^https?:\/\/[^/]+\/[\w.-]+\/[\w.-]+\/pull\/\d+/.test(v) && !/^[\w.-]+\/[\w.-]+#\d+$/.test(v)) return S.trackInvalid;
    await act("track", { ref: v }, "github-tracked");
    done();
  });
  ref.focus();
}

export function clearColumnDialog(column: string, tickets: Ticket[], act: Act, done: () => void): void {
  form(S.clearColumnTitle(tickets.length, column), S.remove, [h("p", {}, S.clearColumnBody)], async () => {
    try {
      await act("remove-many", { ids: tickets.map((t) => t.id) });
    } finally {
      done();
    }
  }, true);
}

export function removeDialog(t: Ticket, act: Act, done: () => void): void {
  form(S.removeTitle(t.key), S.remove, [h("p", {}, S.removeBody)], async () => {
    await act("remove", { id: t.id });
    done();
  }, true);
}
