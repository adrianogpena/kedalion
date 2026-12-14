/**
 * Project images of the rendered view. The `raw` route needs the token header, so an `<img src>` cannot
 * use it: the renderer is given an inert URL that carries the path, and each such image is replaced by
 * one that shows the loaded bytes as a blob URL.
 */
const MARK = "data:,";

export const imageMark = (path: string): string => MARK + encodeURIComponent(path);

/** Loads the marked images under `root`; returns the revoke of their URLs. */
export function loadImages(root: HTMLElement, load: (path: string) => Promise<Blob>): () => void {
  let gone = false;
  const urls: string[] = [];
  for (const old of root.querySelectorAll<HTMLImageElement>(`img[src^="${MARK}"],img[data-md-svg]`)) {
    const path = decodeURIComponent((old.getAttribute("data-md-svg") ?? old.getAttribute("src")!).slice(MARK.length));
    // A new element: the renderer still writes to the old one for an svg.
    const img = root.ownerDocument.createElement("img");
    img.alt = old.alt;
    img.title = old.title;
    img.className = "md-img-loading";
    old.replaceWith(img);
    load(path).then(
      (blob) => {
        if (gone) return;
        const url = URL.createObjectURL(/\.svg$/i.test(path) ? new Blob([blob], { type: "image/svg+xml" }) : blob);
        urls.push(url);
        img.src = url;
        img.className = "";
      },
      () => {
        if (!gone) img.className = "md-img-error";
      },
    );
  }
  return () => {
    gone = true;
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  };
}
