import { expect, test } from "bun:test";
import { type Finding, isIgnored } from "./ignore";

const f = (kind: string, sel: string, ctx: string): Finding => ({ kind, off: 9.8, sel, ctx, x: 0, y: 0 });

test("the keybinding chord buttons are accepted", () => {
  expect(isIgnored(f("ROW-V", 'button.nc-btn.nc-chord "Rebind Ctrl+4"', 'in div.nc-kb-row "Go to Browser"'))).toBe(true);
});

test("the same kind elsewhere, or another kind on a chord, is reported", () => {
  expect(isIgnored(f("ROW-V", 'button.nc-btn.nc-scard-menu "Sessions menu"', 'in summary "Sessions"'))).toBe(false);
  expect(isIgnored(f("INNER-V", 'button.nc-btn.nc-chord "Rebind Ctrl+4"', 'in div.nc-kb-row'))).toBe(false);
});
