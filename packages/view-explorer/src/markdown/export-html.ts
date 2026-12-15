/**
 * Export of a Markdown file as a standalone HTML page (explorer.md "Markdown"): the rendered view's
 * render and sanitize, local images embedded, CSS inline, no scripts, saved through the save dialog.
 */
import { renderMarkdown } from "../../../editor/src/markdown";
import { baseName } from "../actions/paths";
import { fetchRaw } from "../state/raw";
import { explorerMarkdownStrings as S } from "@kedalion/strings";
import type { ExplorerState, FileRef } from "../types";
import { imageMark } from "./images";
import { resolveProjectPath } from "./paths";

/** Largest local image embedded as a data URI. */
export const MAX_EMBED_BYTES = 2 * 1024 * 1024;

const CSS = `
html{background:#fff;color:#1f2328}
body{max-width:860px;margin:2rem auto;padding:0 1rem;font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:break-word}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.6em 0 .6em}
h1,h2{border-bottom:1px solid #d0d7de;padding-bottom:.3em}
a{color:#0969da}
img{max-width:100%;height:auto}
pre,code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:.9em}
code{background:#eff1f3;padding:.15em .35em;border-radius:4px}
pre{background:#f6f8fa;border:1px solid #d0d7de;border-radius:6px;padding:.8rem 1rem;overflow:auto}
pre code{background:none;padding:0}
blockquote{margin:1em 0;padding:0 1em;color:#59636e;border-left:4px solid #d0d7de}
table{border-collapse:collapse;margin:1em 0}
th,td{border:1px solid #d0d7de;padding:.35em .7em;text-align:left}
th{background:#f6f8fa}
hr{border:0;border-top:1px solid #d0d7de}
.md-frontmatter{font-size:.85em}
.md-img-blocked{padding:0 .4em;border:1px dashed #d0d7de;color:#59636e;font-size:.85em}
@media print{
html,body,pre,code,th{background:none!important;color:#000}
body{max-width:none;margin:0;padding:0}
pre{border-color:#999;white-space:pre-wrap;word-break:break-word}
pre,table,tr,img,blockquote{break-inside:avoid;page-break-inside:avoid}
h1,h2,h3,h4,h5,h6{break-after:avoid;page-break-after:avoid}
a{color:#000;text-decoration:underline}
a[href^="http"]::after{content:" (" attr(href) ")";font-size:.85em}
}
`;

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function dataUri(blob: Blob, mime: string): Promise<string> {
  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${mime};base64,${btoa(bin)}`;
  });
}

/** The data URI of a project image, or null (it then becomes its alt text). */
async function embed(file: FileRef, target: string, raw: typeof fetchRaw): Promise<string | null> {
  const path = resolveProjectPath(file.path, target);
  if (!path) return null;
  try {
    const blob = await raw({ project: file.project, path });
    // The server's type for an svg is not one an <img> draws.
    const mime = /\.svg$/i.test(path) ? "image/svg+xml" : blob.type.split(";")[0]!;
    return blob.size <= MAX_EMBED_BYTES && /^image\/[\w.+-]+$/i.test(mime) ? await dataUri(blob, mime) : null;
  } catch {
    return null;
  }
}

/** The page for `markdown` (unsaved text included), as the file at `file` renders it. Needs a DOM. */
export async function buildExportHtml(markdown: string, file: FileRef, raw: typeof fetchRaw = fetchRaw): Promise<string> {
  const box = document.createElement("div");
  // Mermaid stays a code block: a diagram is drawn later and in the app's theme.
  const view = renderMarkdown(box, { text: markdown, rawUrl: imageMark, onLink: () => {}, mermaid: false, blockedLabel: S.imageBlocked });
  // The renderer strips ids; the page has no scripts, so its `#anchor` links need them back.
  for (const heading of box.querySelectorAll("[data-anchor]")) heading.id = heading.getAttribute("data-anchor")!;
  // The renderer goes on writing to its box (highlighting, svg images) until it is destroyed.
  const page = box.firstElementChild!.cloneNode(true) as HTMLElement;
  view.destroy();
  box.replaceChildren(page);
  const uris = new Map<string, Promise<string | null>>();
  const images = [...box.querySelectorAll<HTMLImageElement>("img")].map(async (img) => {
    const mark = img.getAttribute("data-md-svg") ?? img.getAttribute("src") ?? "";
    // A data URI written in the file is already part of the page.
    if (!mark.startsWith(imageMark(""))) return;
    const target = decodeURIComponent(mark.slice(imageMark("").length));
    let uri = uris.get(target);
    if (!uri) uris.set(target, (uri = embed(file, target, raw)));
    const src = await uri;
    if (!src) return img.replaceWith(document.createTextNode(img.alt));
    img.removeAttribute("data-md-svg");
    img.removeAttribute("class");
    img.setAttribute("src", src);
  });
  await Promise.all(images);
  // A second guard after the sanitizer.
  for (const el of box.querySelectorAll("*")) {
    if (el.tagName === "SCRIPT") el.remove();
    else for (const { name } of [...el.attributes]) if (name.startsWith("on")) el.removeAttribute(name);
  }
  return `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(baseName(file.path))}</title>\n<style>${CSS}</style>\n</head>\n<body>\n${box.innerHTML}\n</body>\n</html>\n`;
}

/** Asks where to save and writes the page there; false when cancelled or failed (the failure is reported). */
export async function exportMarkdownHtml(
  state: Pick<ExplorerState, "deps" | "projects" | "names">,
  file: FileRef,
  markdown: string,
  raw: typeof fetchRaw = fetchRaw,
): Promise<boolean> {
  const { deps, projects, names } = state;
  const root = projects.get(file.project)?.path;
  const folder = file.path.split("/").slice(0, -1);
  const target = await deps.ask.file({
    mode: "save",
    purpose: "file-export",
    name: `${baseName(file.path).replace(/(?!^)\.[^.]*$/, "")}.html`,
    ...(root ? { start: [root.replace(/[\\/]$/, ""), ...folder].join("/") } : {}),
    filters: [{ label: S.htmlFiles, extensions: ["html", "htm"] }],
  });
  if (target === undefined) return false;
  try {
    const text = await buildExportHtml(markdown, file, raw);
    const reply = await deps.call("files.saveNew", { text, encoding: "utf8", eol: "LF", target });
    const saved = projects.locate(reply.path);
    if (saved) names.invalidate(saved.project);
    deps.notify.notice(S.exported(reply.path));
    return true;
  } catch (error) {
    deps.notify.errorBar("explorer.markdown.export", S.exportFailed(error instanceof Error ? error.message : String(error)));
    return false;
  }
}
