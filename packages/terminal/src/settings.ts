import { setting, settingsGroup } from "@kedalion/contract";
import { isShellId } from "@kedalion/contract/terminal-protocol";
import { z } from "zod";

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

const profile = z
  .strictObject({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(80),
    shell: z.string().refine((s) => s === "custom" || isShellId(s), { message: "Unknown shell." }),
    command: z.string().max(1024).optional(),
    args: z.array(z.string().max(1024)).max(50).optional(),
    env: z
      .record(z.string().max(128).regex(ENV_KEY), z.string().max(4096))
      .refine((e) => Object.keys(e).length <= 50, { message: "At most 50 variables." })
      .optional(),
    cwd: z.string().max(1024).optional(),
    icon: z.string().max(64).optional(),
    hidden: z.boolean().optional(),
    shellIntegration: z.boolean().optional(),
  })
  .refine((p) => p.shell !== "custom" || (p.command !== undefined && p.command !== ""), {
    message: "A custom profile needs a command.",
    path: ["command"],
  })
  .refine((p) => p.command === undefined || p.command === "" || isAbsolutePath(p.command), {
    message: "The command must be an absolute path.",
    path: ["command"],
  });

function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

const profiles = z
  .array(profile)
  .max(50)
  .refine((list) => new Set(list.map((p) => p.id)).size === list.length, { message: "Profile ids must be distinct." });

const shellPaths = z.record(z.string(), z.string().max(1024)).refine(
  (m) => Object.entries(m).every(([k, v]) => isShellId(k) && (v === "" || isAbsolutePath(v))),
  { message: "Use a shell id and an absolute path." },
);

export const terminalGroup = settingsGroup("terminal", {
  defaultProfile: setting(z.string().min(1).max(64), { label: "Default profile", default: "auto" }),
  cwd: setting(z.string().max(1024), { label: "Start folder", default: "" }),
  profiles: setting(profiles, { label: "Profiles", default: [] }),
  shellPaths: setting(shellPaths, { label: "Shell locations", default: {} }),
  shellIntegration: setting(z.boolean(), { label: "Shell integration", default: true }),
  fontSize: setting(z.number().int().min(8).max(32), { label: "Font size", default: 13 }),
  cursorStyle: setting(z.enum(["block", "bar", "underline"]), { label: "Cursor style", default: "underline" }),
  cursorBlink: setting(z.boolean(), { label: "Cursor blink", default: false }),
  copyOnSelect: setting(z.boolean(), { label: "Copy on select", default: true }),
  rightClickPaste: setting(z.boolean(), { label: "Right click pastes", default: true }),
  ligatures: setting(z.boolean(), { label: "Ligatures", default: true }),
  scrollbar: setting(z.enum(["visible", "hover", "hidden"]), { label: "Scrollbar", default: "hidden" }),
  scrollback: setting(z.number().int().min(100).max(100_000), { label: "Scrollback lines", default: 5000 }),
});

/** Settings group `terminal` (keys `terminal.*`). */
export const terminalSettings = { terminal: terminalGroup };

export type TerminalSettings = z.output<typeof terminalGroup>;

/** The `terminal` group of a config value; defaults when it is missing or does not parse. */
export function readTerminalSettings(config: Record<string, unknown>): TerminalSettings {
  const parsed = terminalGroup.safeParse(config.terminal ?? {});
  return parsed.success ? parsed.data : terminalGroup.parse({});
}
