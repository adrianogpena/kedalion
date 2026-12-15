import { notify } from "../../../../ui/src/core/services";
import { dashboardOpsStrings as S } from "@kedalion/strings";
import type { PanelCtx, PanelHandle, PanelRenderer, SourceState } from "../../types";
import { button, clear, dot, errText, h, hint } from "./dom";
import type { CtrSideArg } from "./ctr-side";

export interface ContainerItem {
  id: string;
  name: string;
  ports: string;
  image: string;
  state: string;
  status: string;
  created: number;
  pinned?: boolean;
  tone: "ok" | "warn" | "danger" | "neutral";
}

export interface ContainersPanelData {
  machineDown: boolean;
  engine: "podman" | "docker";
  containers: ContainerItem[];
}

const TONE: Record<ContainerItem["tone"], string> = { ok: "ok", warn: "warn", danger: "crit", neutral: "" };

export const parseLines = (text: unknown): string[] =>
  String(text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

export function parseLogFiles(text: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of parseLines(text)) {
    const i = l.indexOf("=");
    if (i > 0 && i < l.length - 1) out[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return out;
}

export function formatLogFiles(map: Record<string, string>): string {
  return Object.entries(map)
    .filter(([, p]) => p)
    .map(([n, p]) => `${n}=${p}`)
    .join("\n");
}

export const containersRenderer: PanelRenderer = {
  kind: "containers",
  mount(body: HTMLElement, ctx: PanelCtx): PanelHandle {
    let data: ContainersPanelData | undefined;
    const busy = new Set<string>();

    const fail = (e: unknown) => notify.toast({ level: "error", text: errText(e, S.podsFailed) });

    const run = async (action: string, name: string) => {
      busy.add(name);
      render();
      try {
        await ctx.act(action, { name });
        await ctx.refresh();
      } catch (e) {
        fail(e);
      } finally {
        busy.delete(name);
        render();
      }
    };

    const togglePin = (name: string) => {
      const pins = parseLines(ctx.config.pinned);
      const next = pins.includes(name) ? pins.filter((p) => p !== name) : [...pins, name];
      void ctx.saveConfig({ pinned: next.join("\n") }).then(() => ctx.refresh());
    };

    const saveLogFile = async (name: string, path: string) => {
      const map = parseLogFiles(ctx.config.logFiles);
      if (path) map[name] = path;
      else delete map[name];
      await ctx.saveConfig({ logFiles: formatLogFiles(map) });
    };

    const open = (c: ContainerItem) => {
      const arg: CtrSideArg = {
        name: c.name,
        image: c.image,
        state: c.state,
        logFile: parseLogFiles(ctx.config.logFiles)[c.name] ?? "",
        saveLogFile,
      };
      ctx.openSide("ctr", arg);
    };

    const iconBtn = (c: ContainerItem, act: string, label: string, onClick: () => void) =>
      button("", { class: "nc-btn", "data-act": act, "data-id": c.name, title: label, "aria-label": label, "data-icon": ({ "ctr-stop": "stop", "ctr-restart": "refresh", "ctr-start": "play", "ctr-pin": "pin" } as Record<string, string>)[act] ?? "" }, onClick);

    const row = (c: ContainerItem): HTMLElement => {
      const running = c.state === "running" || c.state === "restarting";
      const pinned = !!c.pinned;
      const el = h(
        "div",
        { class: "ops-row ops-ctr", "data-ctr": c.name, role: "button", tabindex: "0" },
        dot(TONE[c.tone]),
        h(
          "div",
          { class: "ops-main" },
          h("b", { class: "ops-title" }, c.name),
          h("div", { class: "ops-meta" }, h("span", {}, c.image), c.ports ? h("span", { class: "ops-mono" }, c.ports) : false, h("span", {}, c.status)),
        ),
        busy.has(c.name)
          ? h("span", { class: "nc-spin", "aria-label": S.ctrWorking })
          : running
            ? h("span", { class: "ops-btns" }, iconBtn(c, "ctr-stop", S.ctrStop, () => void run("stop", c.name)), iconBtn(c, "ctr-restart", S.ctrRestart, () => void run("restart", c.name)))
            : iconBtn(c, "ctr-start", S.ctrStart, () => void run("start", c.name)),
        iconBtn(c, "ctr-pin", pinned ? S.ctrUnpin : S.ctrPin, () => togglePin(c.name)),
      );
      el.addEventListener("click", () => open(c));
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") open(c);
      });
      return el;
    };

    function render() {
      clear(body);
      if (!data) return;
      if (data.machineDown) {
        body.append(
          hint(
            S.ctrMachineDown,
            S.ctrMachineHint,
            data.engine === "podman" &&
              button(S.ctrStartMachine, { "data-act": "ctr-machine", "data-variant": "primary" }, () => {
                void ctx
                  .act("machine-start")
                  .then(() => ctx.refresh())
                  .catch(fail);
              }),
          ),
        );
        return;
      }
      const showStopped = ctx.config.showStopped !== false;
      const list = data.containers.filter((c) => showStopped || c.state !== "exited");
      if (!list.length) {
        body.append(hint(S.ctrNone));
        return;
      }
      const ul = h("div", { class: "ops-rows" });
      for (const c of list) ul.append(row(c));
      body.append(ul);
    }

    render();
    return {
      update(d: unknown, _state: SourceState | undefined) {
        data = d as ContainersPanelData | undefined;
        render();
      },
      destroy() {
        clear(body);
      },
    };
  },
};
