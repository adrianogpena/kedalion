import { expect, test } from "bun:test";
import { isModuleDef } from "@kedalion/core";
import { gitModule } from "../src/module";

test("the module is a static ModuleDef with the four routes", () => {
  expect(isModuleDef(gitModule)).toBe(true);
  expect(gitModule.id).toBe("git");
  expect(gitModule.routes.map((r) => r.def.id).sort()).toEqual(["git.branches", "git.file", "git.log", "git.status"]);
});
