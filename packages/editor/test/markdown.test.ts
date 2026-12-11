import { describe, expect, test } from "bun:test";
import { useDom } from "../../ui/test/dom";
import { FORBIDDEN_ATTRS, FORBIDDEN_TAGS, headingSlugs, imageSource, linkKind, renderMarkdown, tickWidth } from "../src/markdown";

useDom();

const render = (text: string, onLink: (href: string) => void = () => undefined) => {
  const el = document.createElement("div");
  document.body.append(el);
  const view = renderMarkdown(el, { text, rawUrl: (p) => `/raw/${p}`, onLink, mermaid: false });
  return { el, view };
};

describe("policy data", () => {
  test("forbidden lists", () => {
    expect([...FORBIDDEN_TAGS]).toEqual(["style", "iframe", "form", "object", "embed", "video", "audio", "source", "track", "picture", "input", "button"]);
    expect([...FORBIDDEN_ATTRS]).toEqual(["style", "ping", "download", "formaction", "background", "id", "name"]);
  });

  test("link kinds", () => {
    expect(linkKind("#x")).toBe("anchor");
    expect(linkKind("https://a.b")).toBe("external");
    expect(linkKind("docs/a%20b.md")).toBe("file");
    expect(linkKind("/readme.md")).toBe("file");
    expect(linkKind("javascript:alert(1)")).toBeNull();
    expect(linkKind("data:text/html,x")).toBeNull();
    expect(linkKind("//evil.example/x")).toBeNull();
    expect(linkKind("file:///c:/x")).toBeNull();
  });

  test("image sources", () => {
    expect(imageSource("data:image/png;base64,AAAA").kind).toBe("data");
    expect(imageSource("data:image/svg+xml;base64,AAAA").kind).toBe("blocked");
    expect(imageSource("https://x/y.png").kind).toBe("blocked");
    expect(imageSource("//x/y.png").kind).toBe("blocked");
    expect(imageSource("img/a%20b.png?x=1")).toEqual({ kind: "project", path: "img/a b.png" });
  });

  test("anchors and ticks", () => {
    expect(headingSlugs(["Hello World", "Hello World", "Ação!", "A_b-c"])).toEqual(["hello-world", "hello-world-1", "ação", "a_b-c"]);
    expect([1, 2, 3, 5].map(tickWidth)).toEqual([20, 14, 8, 8]);
  });
});

describe("renderMarkdown", () => {
  test("headings list and anchors", () => {
    const { el, view } = render("# One\n\n## Two\n\n## Two\n");
    expect(view.headings).toEqual([
      { level: 1, text: "One", slug: "one" },
      { level: 2, text: "Two", slug: "two" },
      { level: 2, text: "Two", slug: "two-1" },
    ]);
    expect(el.querySelector("h2:nth-of-type(2)")?.getAttribute("data-anchor")).toBe("two-1");
    view.destroy();
  });

  test("scripts, handlers, iframes, forms and styles are removed", () => {
    const { el, view } = render(
      [
        "<script>alert(1)</script>",
        '<p onclick="x()" style="color:red" id="a" name="b">hi</p>',
        '<iframe src="https://x"></iframe>',
        '<form action="/x"><input name="q"><button formaction="/y">go</button></form>',
        "<style>p{color:red}</style>",
        '<video src="a.mp4"></video><audio src="a.mp3"></audio><object data="x"></object><embed src="x">',
        '<svg onload="x()"><script>1</script></svg>',
      ].join("\n"),
    );
    const html = el.innerHTML;
    for (const bad of ["<script", "onclick", "onload", "<iframe", "<form", "<input", "<button", "<style", "<video", "<audio", "<object", "<embed", "<svg"]) {
      expect(html).not.toContain(bad);
    }
    const p = el.querySelector("p")!;
    expect(p.textContent).toBe("hi");
    for (const a of FORBIDDEN_ATTRS) expect(p.hasAttribute(a)).toBe(false);
    view.destroy();
  });

  test("links", () => {
    const { el, view } = render("[a](javascript:alert(1)) [b](data:text/html,x) [c](https://x.y) [d](docs/a.md) [e](#one)\n\n# One");
    const links = [...el.querySelectorAll("a")];
    expect(links[0]!.hasAttribute("href")).toBe(false);
    expect(links[1]!.hasAttribute("href")).toBe(false);
    expect(links[2]!.getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[2]!.getAttribute("target")).toBe("_blank");
    expect(links[3]!.getAttribute("href")).toBe("docs/a.md");
    view.destroy();
  });

  test("link clicks go to onLink; anchors scroll", () => {
    const hits: string[] = [];
    const { el, view } = render("[c](https://x.y) [d](docs/a.md) [e](#one)\n\n# One", (h) => hits.push(h));
    for (const a of el.querySelectorAll("a")) a.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(hits).toEqual(["https://x.y", "docs/a.md"]);
    view.destroy();
  });

  test("images: remote, data svg and srcset are blocked; data png and project paths stay", () => {
    const { el, view } = render(
      [
        "![r](https://x.y/a.png)",
        "![s](data:image/svg+xml;base64,AAAA)",
        "![d](data:image/png;base64,AAAA)",
        "![p](img/a%20b.png)",
        '<img src="//x.y/a.png" srcset="https://x.y/b.png 2x" alt="z">',
      ].join("\n\n"),
    );
    expect(el.querySelectorAll(".md-img-blocked").length).toBe(3);
    const imgs = [...el.querySelectorAll("img")];
    expect(imgs.length).toBe(2);
    expect(imgs[0]!.getAttribute("src")).toStartWith("data:image/png;base64,");
    expect(imgs[1]!.getAttribute("src")).toBe("/raw/img/a b.png");
    expect(el.innerHTML).not.toContain("srcset");
    view.destroy();
  });

  test("front matter becomes a table", () => {
    const { el, view } = render("---\ntitle: Hi\ntags: [a]\n---\n# H\n");
    expect(el.querySelector("table.md-frontmatter th")?.textContent).toBe("title");
    expect(view.headings.length).toBe(1);
    view.destroy();
  });

  test("destroy empties the view", () => {
    const { el, view } = render("# One");
    view.destroy();
    expect(el.querySelector("h1")).toBeNull();
  });
});
