import { describe, expect, test } from "bun:test";
import { useDom } from "../../../ui/test/dom";
import { parseProfiles, profileLines, profilesControl } from "../../src/settings/profiles";

useDom();

const LINES = ["Miles RIA = https://a.test/ http://localhost:8180/milesria/", "Other = https://o.test/x/"];

function mount(value: string[]) {
  const saved: string[][] = [];
  const host = document.createElement("div");
  const control = profilesControl();
  const run = (v: string[]) => control(host, { key: "browser.profiles", value: v, get: (() => undefined) as never, save: async (n) => void saved.push(n as string[]) });
  run(value);
  return { host, saved, run };
}

describe("profiles control", () => {
  test("parses and writes back the setting lines", () => {
    expect(parseProfiles(["bad", "A = nope", ...LINES]).map((p) => p.name)).toEqual(["Miles RIA", "Other"]);
    expect(profileLines(parseProfiles(LINES))).toEqual(LINES);
  });

  test("each profile is a collapsed row showing only its name, with one line per URL inside", () => {
    const { host } = mount(LINES);
    const rows = [...host.querySelectorAll("details.br-set-profile")] as HTMLDetailsElement[];
    expect(rows.map((r) => r.querySelector(".br-set-profile-name")?.textContent)).toEqual(["Miles RIA", "Other"]);
    expect(rows.every((r) => !r.open)).toBe(true);
    const urls = [...rows[0]!.querySelectorAll(".br-set-profile-url input")].map((i) => (i as HTMLInputElement).value);
    expect(urls).toEqual(["https://a.test/", "http://localhost:8180/milesria/", ""]);
  });

  test("removing a URL saves the profile without it; removing the last one drops the profile", () => {
    const { host, saved } = mount(LINES);
    (host.querySelector('details[data-profile="Miles RIA"] .br-set-profile-url button') as HTMLButtonElement).click();
    expect(saved.at(-1)).toEqual(["Miles RIA = http://localhost:8180/milesria/", "Other = https://o.test/x/"]);
    (host.querySelector('details[data-profile="Other"] .br-set-profile-url button') as HTMLButtonElement).click();
    expect(saved.at(-1)).toEqual(["Miles RIA = https://a.test/ http://localhost:8180/milesria/"]);
  });

  test("adding a URL appends it and a URL of another profile is refused", () => {
    const { host, saved } = mount(LINES);
    const row = host.querySelector('details[data-profile="Miles RIA"]')!;
    const field = row.querySelector(".br-set-profile-url:last-of-type input") as HTMLInputElement;
    const add = row.querySelector(".br-set-profile-url:last-of-type button") as HTMLButtonElement;
    field.value = "https://o.test/x/";
    add.click();
    expect(saved).toEqual([]);
    expect(host.querySelector(".nc-field-error")?.textContent).toContain("already belongs to Other");
    field.value = "https://b.test/";
    add.click();
    expect(saved.at(-1)?.[0]).toBe("Miles RIA = https://a.test/ http://localhost:8180/milesria/ https://b.test/");
  });

  test("a new profile needs a name and a URL; open rows stay open after a reload", () => {
    const { host, saved, run } = mount(LINES);
    const [name, url] = [...host.querySelectorAll(".br-set-profile-new input")] as HTMLInputElement[];
    (host.querySelector(".br-set-profile-new button") as HTMLButtonElement).click();
    expect(saved).toEqual([]);
    name!.value = "Third";
    url!.value = "http://t.test/";
    (host.querySelector(".br-set-profile-new button") as HTMLButtonElement).click();
    expect(saved.at(-1)).toEqual([...LINES, "Third = http://t.test/"]);
    run([...LINES, "Third = http://t.test/"]);
    expect((host.querySelector('details[data-profile="Third"]') as HTMLDetailsElement).open).toBe(true);
  });
});
