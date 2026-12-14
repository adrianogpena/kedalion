export const pdfStrings = {
  page: "Page",
  goTo: "Go to page",
  of: (count: number) => `of ${count}`,
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  fit: "Fit width",
  layers: (count: number) => `Layers (${count})`,
  broken: (reason: string) => `Could not show this PDF: ${reason}`,
  pageBroken: (page: number, reason: string) => `Page ${page}: ${reason}`,
};
