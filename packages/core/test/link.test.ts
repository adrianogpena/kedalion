import { expect, test } from "bun:test";
import { parseLink } from "../src/link";

const cases: [string, unknown][] = [
  ["kedalion://explorer?path=C%3A%5Cx", { verb: "explorer", path: "C:\\x" }],
  ["KEDALION://Explorer?path=/a", { verb: "explorer", path: "/a" }],
  ["kedalion://explorer/?path=/a", { verb: "explorer", path: "/a" }],
  ["kedalion://session?id=abc-1", { verb: "session", id: "abc-1" }],
  ["kedalion://browser?url=https%3A%2F%2Fa.b%2F%3Fq%3D1", { verb: "browser", url: "https://a.b/?q=1", external: false }],
  ["kedalion://browser?url=https%3A%2F%2Fa.b&external=1", { verb: "browser", url: "https://a.b", external: true }],
  ["kedalion://view?id=agents", { verb: "view", id: "agents" }],
  ["kedalion://view/?id=settings", { verb: "view", id: "settings" }],
  ["kedalion://focus", { verb: "focus" }],
  ["kedalion://focus/", { verb: "focus" }],
  ["kedalion://view?id=nope", undefined],
  ["kedalion://explorer", undefined],
  ["kedalion://unknown?x=1", undefined],
  ["http://explorer?path=/a", undefined],
  [`kedalion://explorer?path=${"a".repeat(2048)}`, undefined],
];

for (const [uri, want] of cases) {
  test(uri.slice(0, 60), () => expect(parseLink(uri)).toEqual(want as never));
}

test("an unknown verb is logged", () => {
  const logged: string[] = [];
  parseLink("kedalion://nope", (m) => logged.push(m));
  expect(logged).toEqual(['link ignored: unknown verb "nope"']);
});

test("2048 characters is the cap", () => {
  const prefix = "kedalion://explorer?path=";
  expect(parseLink(prefix + "a".repeat(2048 - prefix.length))).toBeDefined();
  expect(parseLink(prefix + "a".repeat(2049 - prefix.length))).toBeUndefined();
});
