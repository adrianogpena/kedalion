import { dashboardOpsStrings as S } from "@kedalion/strings";
import type { SideCtx, SideRenderer } from "../../types";
import { chip, clear, errText, h, hint } from "./dom";

export interface CtrSideArg {
  name: string;
  image?: string;
  state?: string;
  /** The host log path set for this container, "" for none. */
  logFile: string;
  /** Saves `name=path` in the panel config (empty path removes). */
  saveLogFile(name: string, path: string): Promise<void>;
}

export const CTR_POLL_MS = 3000;

export const ctrSideRenderer: SideRenderer = {
  type: "ctr",
  mount(el: HTMLElement, arg: unknown, sctx: SideCtx) {
    const a = arg as CtrSideArg;
    let tab: "logs" | "files" = "logs";
    let destroyed = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let path = a.logFile;

    sctx.setTitle(a.name);
    const head = h(
      "div",
      { class: "ops-sec" },
      h("div", { class: "ops-chips" }, a.state ? chip(a.state, a.state === "running" ? "ok" : "") : false),
      h("b", {}, a.name),
      h("span", { class: "ops-muted" }, a.image ?? ""),
    );
    const tabs = h("div", { class: "ops-tabs", role: "tablist" });
    const content = h("div", { class: "ops-content" });
    el.append(head, tabs, content);

    const stop = () => {
      if (timer) clearInterval(timer);
      timer = undefined;
    };

    const load = async (pre: HTMLElement, action: "logs" | "file-logs", payload: unknown, myTab: string) => {
      try {
        const r = (await sctx.act("containers", action, payload)) as { lines?: string[] } | null;
        if (destroyed || tab !== myTab) return;
        pre.textContent = (r?.lines ?? []).join("\n");
      } catch (e) {
        if (!destroyed && tab === myTab) pre.textContent = errText(e, S.podsFailed);
      }
    };

    const showLogs = () => {
      const pre = h("pre", { class: "ops-pre", "data-ctr-log": "", role: "log" });
      content.append(pre, h("div", { class: "ops-foot" }, S.ctrLogFooter));
      const poll = () => void load(pre, "logs", { name: a.name }, "logs");
      poll();
      timer = setInterval(poll, CTR_POLL_MS);
    };

    const showFiles = () => {
      const input = h("input", { class: "nc-input", "data-logpath": "", value: path, placeholder: `C:/logs/${a.name}.log` });
      const out = h("div", {});
      const draw = async () => {
        clear(out);
        if (!path) {
          out.append(hint(S.ctrFileNone));
          return;
        }
        const pre = h("pre", { class: "ops-pre" });
        out.append(pre, h("div", { class: "ops-foot" }, S.ctrFileFooter));
        await load(pre, "file-logs", { path }, "files");
      };
      const commit = () => {
        const next = input.value.trim();
        if (next === path) return;
        path = next;
        void a.saveLogFile(a.name, next).then(draw, (e: unknown) => {
          clear(out);
          out.append(hint(errText(e, S.podsFailed)));
        });
      };
      input.addEventListener("change", commit);
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") commit();
      });
      content.append(h("div", { class: "ops-sec" }, h("label", { class: "ops-field" }, S.ctrFileLabel, input, h("small", {}, S.ctrFileHint))), out);
      void draw();
    };

    const select = (t: "logs" | "files") => {
      tab = t;
      stop();
      clear(content);
      for (const b of tabs.children) b.setAttribute("aria-selected", String(b.getAttribute("data-tab") === t));
      if (t === "logs") showLogs();
      else showFiles();
    };

    for (const [id, label] of [["logs", S.ctrTabLogs], ["files", S.ctrTabFiles]] as const) {
      const b = h("button", { type: "button", role: "tab", class: "nc-tab", "data-tab": id }, label);
      b.addEventListener("click", () => select(id));
      tabs.append(b);
    }
    select("logs");

    return {
      destroy() {
        destroyed = true;
        stop();
        clear(el);
      },
    };
  },
};
