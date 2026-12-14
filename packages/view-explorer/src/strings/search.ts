export const searchStrings = {
  panel: "Search in files",
  placeholder: (project: string) => `Search in ${project}`,
  query: "Search query",
  syntax:
    'Words must all match; "exact phrase"; a | b for either. Filters: type:file|dir|image|video|audio|archive|doc, larger:10mb, smaller:1gb, newer:7d, older:2026-01-31, case:exact',
  content: "Content",
  close: "Close search",
  results: "Results",
  openFile: "Open file",
  copyPath: "Copy path",
  copyPathLine: "Copy path:line",
  copied: "Copied",
  copyFailed: "Could not copy to the clipboard.",

  quickTitle: "Quick open",
  quickPlaceholder: "File name (recent first)",
  quickLabel: "File name",
  files: "Files",
  loading: "Loading file names…",
  noMatch: "No match",
  count: (n: number, more: boolean) => (more ? `First ${n} files` : n === 1 ? "1 file" : `${n} files`),
};
