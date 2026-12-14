/** pdf.js and its worker, imported on demand. Its own chunk, so `import.meta.url` sits next to the emitted worker asset. */
import * as pdfjs from "pdfjs-dist";
// @ts-ignore: no types; the file loader gives the asset's path.
import worker from "pdfjs-dist/build/pdf.worker.min.mjs" with { type: "file" };

pdfjs.GlobalWorkerOptions.workerSrc = new URL(worker as string, import.meta.url).href;

export const getDocument = pdfjs.getDocument;
