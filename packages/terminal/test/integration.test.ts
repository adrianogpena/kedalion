import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureIntegrationFiles, integratedShell, integrationFiles, withIntegration } from "../src/integration";

const root = mkdtempSync(join(tmpdir(), "kd-shell-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("withIntegration", () => {
  const dir = "/h/shell";
  test("bash and git-bash use --rcfile and drop login flags", () => {
    expect(withIntegration("bash", ["/bin/bash", "-l"], {}, dir)).toEqual({
      argv: ["/bin/bash", "--rcfile", "/h/shell/bash.sh", "-i"],
      env: {},
    });
    expect(withIntegration("git-bash", ["C:\\Git\\bin\\bash.exe", "--login", "-i"], {}, "C:\\k\\shell").argv).toEqual([
      "C:\\Git\\bin\\bash.exe",
      "--rcfile",
      "C:/k/shell/bash.sh",
      "-i",
    ]);
  });

  test("zsh sets ZDOTDIR and remembers the user's", () => {
    const a = withIntegration("zsh", ["/bin/zsh", "-l"], { ZDOTDIR: "/u" }, dir);
    expect(a.argv).toEqual(["/bin/zsh", "-l"]);
    expect(a.env.ZDOTDIR).toBe(join(dir, "zsh"));
    expect(a.env.KEDALION_USER_ZDOTDIR).toBe("/u");
    expect(withIntegration("zsh", ["/bin/zsh"], {}, dir).env.KEDALION_USER_ZDOTDIR).toBe("");
  });

  test("fish, powershell and cmd", () => {
    expect(withIntegration("fish", ["/bin/fish", "-l"], {}, dir).argv.slice(-2)).toEqual([
      "--init-command",
      `source '${join(dir, "fish.fish").replace(/[\\']/g, "\\$&")}'`,
    ]);
    const ps = withIntegration("pwsh", ["pwsh", "-NoLogo"], {}, dir).argv;
    expect(ps.slice(2, 4)).toEqual(["-NoExit", "-Command"]);
    expect(ps[4]).toBe(`. ([scriptblock]::Create([IO.File]::ReadAllText('${join(dir, "pwsh.ps1")}')))`);
    expect(withIntegration("cmd", ["cmd.exe"], { PROMPT: "$P$G" }, dir).env.PROMPT).toBe(
      "$E]133;D$E\\$E]7;file://localhost/$P$E\\$E]133;A$E\\$P$G$E]133;B$E\\",
    );
    expect(withIntegration("cmd", ["cmd.exe"], {}, dir).env.PROMPT).toContain("133;A$E\\$P$G$E]133;B");
  });
});

describe("integratedShell", () => {
  test("auto uses the executable base name; custom and unknown get nothing", () => {
    expect(integratedShell("auto", ["/usr/bin/zsh", "-l"])).toBe("zsh");
    expect(integratedShell("auto", ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"])).toBe("powershell");
    expect(integratedShell("auto", ["/bin/sh"])).toBeNull();
    expect(integratedShell("custom", ["/x/bash"])).toBeNull();
    expect(integratedShell("wsl", ["wsl.exe"])).toBeNull();
    expect(integratedShell("bash", ["/bin/bash"])).toBe("bash");
  });
});

describe("scripts", () => {
  test("only marks: no prompt drawing, pwsh is CRLF and the others LF", () => {
    const files = integrationFiles();
    expect(Object.keys(files).sort()).toEqual(
      ["bash.sh", "fish.fish", "pwsh.ps1", "zsh/.zlogin", "zsh/.zprofile", "zsh/.zshenv", "zsh/.zshrc"].sort(),
    );
    for (const [name, text] of Object.entries(files)) {
      expect(text).not.toContain("KEDALION_PROMPT");
      expect(text).not.toContain("]633");
      expect(name === "pwsh.ps1" ? text.includes("\r\n") : !text.includes("\r")).toBe(true);
    }
    expect(files["zsh/.zlogin"]).toContain(".zlogin");
    expect(files["zsh/.zlogin"]).not.toContain("__DB_FILE__");
  });
});

describe("ensureIntegrationFiles", () => {
  test("writes the scripts once into the folder", () => {
    const dir = join(root, "ok", "shell");
    ensureIntegrationFiles(dir);
    expect(readFileSync(join(dir, "bash.sh"), "utf8")).toBe(integrationFiles()["bash.sh"]!);
    expect(readFileSync(join(dir, "pwsh.ps1"), "utf8")).toContain("\r\n");
    expect(existsSync(join(dir, "zsh", ".zshrc"))).toBe(true);
    ensureIntegrationFiles(dir);
  });

  test("a link instead of a folder is refused", () => {
    const target = join(root, "target");
    mkdirSync(target);
    const link = join(root, "link");
    symlinkSync(target, link, "junction");
    expect(() => ensureIntegrationFiles(link)).toThrow(`Shell integration folder is not a plain directory: ${link}`);
  });
});
