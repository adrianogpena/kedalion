/** The first 64 KiB of a file as offset, 16 bytes in hex and their printable characters. */
import { bannerHtml } from "@kedalion/nocturne/banner.js";
import { html, render } from "@kedalion/nocturne/escaping.js";
import { explorerViewerStrings as S } from "@kedalion/strings";
import type { Viewer } from "./frame";

export const HEX_LIMIT = 65536;

export function hexDump(bytes: Uint8Array): string {
  const lines: string[] = [];
  for (let at = 0; at < bytes.length; at += 16) {
    const chunk = [...bytes.subarray(at, at + 16)];
    const hex = chunk.map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const ascii = chunk.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${at.toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  ${ascii}`);
  }
  return lines.join("\n");
}

export const hexViewer: Viewer = async (ctx) => {
  const bytes = new Uint8Array(await (await ctx.raw(HEX_LIMIT)).arrayBuffer());
  // Only a full read can be a cut one.
  const size = bytes.length < HEX_LIMIT ? bytes.length : (await ctx.state.deps.call("files.stat", { root: ctx.ref.project, path: ctx.ref.path })).size;
  if (ctx.signal.aborted) return;
  const count = (n: number) => n.toLocaleString("en-US");
  const capped = size > bytes.length ? html`<div class="ex-banners">${bannerHtml({ key: "hex", tone: "info", title: "", text: S.hexCapped(count(bytes.length), count(size)) })}</div>` : "";
  render(ctx.host, html`${capped}<pre class="nc-fv-hex ex-hex" tabindex="0"></pre>`);
  const pre = ctx.host.querySelector("pre")!;
  pre.textContent = hexDump(bytes);
  return { focus: () => pre.focus(), destroy() {} };
};
