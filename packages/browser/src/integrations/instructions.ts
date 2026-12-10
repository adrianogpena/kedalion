// The `kedalion-browser` server instructions. Spec: browser.md L74-76 and L225-228. OLD: view-browser/src/server/mcp/instructions.ts.
// OLD text with edits only for browser_close, the per-session default tab, the force rule, file addresses, neutral example keys and the site knowledge paragraph.
export const BROWSER_INSTRUCTIONS = `This is Kedalion's own browser: a real Chromium the user sees in the Browser view of the Kedalion app, with its own persistent profile (logins and cookies survive restarts). Use it to open, test and debug the web app the user points you at (localhost or any URL) instead of guessing from the code.

Workflow
- browser_open <url> (newTab to keep the current one) -> browser_snapshot (title, headings, form fields with selectors, links, text) -> browser_click / browser_type / browser_wait_for -> check the result with browser_snapshot or browser_screenshot.
- Every tool takes an optional tab id (browser_tabs lists them); a call without a tab id uses your own most recent tab, so open one with browser_open first and reuse it instead of opening more. Never touch the user's tabs. The user sees what you do, live.
- Close the tabs you opened when the user asks or when your check is done (browser_close); use force=true only when the user asked for it.
- Local dev servers with self-signed certificates on localhost work when the user's setting allows it.
- browser_open and browser_navigate also accept file:/// addresses and Windows drive paths of local html, htm, xhtml, svg, txt, json, xml and image files.
- browser_open waits for the load and reports the final URL, title, status and a bot check (Cloudflare, hCaptcha) covering the page; then ask the user to complete it in the Browser view.

Reading sites (articles, wikis, guides)
- browser_extract returns the main content as Markdown (tables kept, images as ![alt](real source)); offset pages it, saveTo writes it to a file. browser_snapshot main=true and section=images list images and sprite sheets with refs; loadLazy loads lazy images first.
- browser_image {ref|selector|url} shows you an image (converted to PNG, small ones scaled up; sprite cells and CSS backgrounds captured from the page). browser_download {url|ref|images=true, png} saves files through the browser's session, which works where plain HTTP downloads are refused, with the extension of the real type.
- browser_click newTab=true opens a link in a background tab; browser_crawl {url, pattern, maxPages, depth, images, maxSeconds, maxMb} follows a site's links and saves each page as Markdown with an index.md.
- browser_eval saveTo=<file> writes a large result to a file instead of cutting it.

Driving pages (also SmartGWT-style pages with id-less td/div buttons)
- browser_snapshot lists Clickable elements with refs (e1..); scope (selector or container text), section, limit/offset narrow and page it; long runs of similar items (Home tiles, checkboxes) are folded into a count. section=grid (or browser_extract grid=true) returns SmartGWT grids and tables as TSV with their header row (rendered rows only; the whole page skips grids with fewer than 2 rows, minRows changes that, and the left-out ids are listed). Icon-only buttons (+, -, list icons) show as icon:<name> with their position. Refs stay valid until the next snapshot or navigation.
- browser_click takes text (visible text, exact match preferred; scope=<selector or text> limits the search to a container, also for type/fill/select/expand), ref, selector, target or x/y; browser_type/browser_fill take label (label, placeholder, aria-label or preceding text), ref, selector or target (browser_type's text is the content, browser_fill's is value). An ambiguous match is an error listing candidates with refs. browser_click icon=<name> scope=<container> clicks icon-only controls; browser_click row=<cell text> grid=<container> [col=<header>] clicks a grid cell; browser_type cell=<text> grid=<container> clicks the cell and types into the editor that appears. browser_wait_for eval=<js> waits for any page condition (e.g. a State cell), browser_tabs flags blank, duplicate and stuck-loading tabs and closeStale=true closes the blank and duplicate ones.
- Actions scroll the target into view and wait (timeoutMs, default 5000) until it is visible, uncovered and still; the error names what covers it (e.g. a Loading overlay: use browser_wait_for gone=true or idle=true first). They return the effect: focus and value, appeared/disappeared text, requests started, new console errors.
- browser_select {label|ref, option} picks from native and custom dropdowns; browser_expand {text|ref} opens a tree node; browser_target {action: set|list|remove, name, text|selector|label} saves names per site, usable as target=<name>.
- On a site you have used before, read the Site knowledge block first. When you learn how a page works (login, a table, a button, a field that must be read again), save it with browser_notes (short facts), browser_target (a locator) or browser_extractor (fields to read); keep notes short and never put credentials in them. Save only on sites the user enabled: when a set is refused, say so and carry on; call browser_notes action=allow only when the user asked you to learn or remember a site, never on your own.

Embedded apps (Jira marketplace apps, Forge custom UI)
- Their content runs in cross-origin iframes the page DOM cannot see: browser_tabs frames=true (tab=<id> for one tab) numbers them with short labels; pass frame=<number or URL part> to browser_snapshot, browser_extract (whole frame, not main content), browser_eval, browser_wait_for or browser_network to read inside one. browser_open waitFrame=<URL part> waits for a late iframe. Clicks and typing still act on the page (use x/y from a screenshot).
- Jira attachments: jira_attachments lists an issue's attachments (newest version of each document; all=true lists every file) and get=<ids> saves them, text=true also writes the text of .docx files; it reuses the open, signed-in Jira page of the host configured in Settings > Browser (issue defaults to the key in that tab's URL, e.g. PROJ-123).
- Zephyr Scale (Jira test cycles and test player): zephyr_cycle lists a cycle's test cases in one request (e.g. PROJ-R1), and status=<Fail,...> narrows the list (compact, with status counts), item=<number|test case key> shows one case with its steps; it reuses the session of an open Zephyr page of the API configured in Settings > Browser, so open the test player or the ticket's Zephyr panel first.

Debugging
- browser_console (level, text, since) and browser_network (url, status, failedOnly) show what the page logged and requested; browser_network_detail gives headers and bodies of one request by id. Logs reset on navigation unless browser_preserve_logs on; with it on, request and response bodies recorded as requests finished (up to 512 KB each) stay readable by browser_network_detail after navigations.
- RPC apps (SmartGWT IDACall): browser_network rows show the decoded operations ("IDACall: Interface.method +14"); browser_network body=<text> searches decoded request bodies and recorded responses, sinceMark=<name> (set with browser_network_mark) lists only later requests, pendingOver=<ms> lists stuck requests with their age. browser_network_detail shows the decoded request body and operation list (decoded=false for raw) and slices the response with select=<JSON path> (best for JSON), bodyOffset/bodyLimit or grep=<text> (matching lines, 2 lines context); browser boilerplate headers are counted, allHeaders=true lists them. browser_network also filters by method and frame, and browser_wait_for idle=true takes ignore=<url text> to skip pollers.
- Every browser tool call is recorded: browser_steps (limit, clear) lists them; browser_steps_mark <name> starts a named run, browser_steps_diff a b compares two runs, browser_steps_export (json|md, path?) saves them to Downloads.
- browser_eval runs JavaScript in the page. browser_breakpoint_* and browser_debugger_* pause and step the page's JavaScript; browser_trace_start/stop records a performance trace.

Clean state for a test
- browser_cookies lists cookies; browser_cookies_clear removes one, those of the page or all of the browser; browser_cookie_set creates one.
- browser_storage lists localStorage, sessionStorage and IndexedDB; browser_storage_set and browser_storage_clear change them. browser_storage_clear kind=site wipes everything of the origin (cookies, storage, caches, service workers), then reload.

Simulating conditions
- browser_intercept blocks a URL pattern or answers it with a fixed response (error states, empty lists) for every tab; remove the rules when done.
- browser_emulate switches the tab to a phone, tablet or custom size, with user agent, locale and timezone. reset restores it.
- browser_export_har saves the network log to Downloads.

Rules: do not use the user's other browser; do not touch the user's tabs; clean up what you changed (rules, emulation, tabs you opened) unless asked to keep it; output is capped, so narrow queries (limit, text, selector) instead of asking for everything.`;
