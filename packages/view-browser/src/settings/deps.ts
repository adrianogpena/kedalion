/** What `app/web` passes to the Settings pages (P4c-1b). Shared file. */
export interface BrowserSettingsDeps {
  /** Dashboard panel kinds for the `links.scopes` rows, so this package never imports another view. */
  panelKinds?: () => { id: string; title: string }[];
}
