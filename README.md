<p align="center">
  <img src="icons/icon128.png" width="96" height="96" alt="Tabalias logo">
</p>

<h1 align="center">Tabalias</h1>

Rename tabs in **Chromium-based** and **Firefox-based** browsers — by hand or with automatic rules. Aliases survive reloads and navigation, and the page's original title is kept so the panel can show it, search by it and restore it as soon as the alias is removed.

Tabalias is an independent project, not affiliated with the Chromium or Firefox projects. It requires Chromium 127+ in Chromium-based browsers and Firefox 142+ in Firefox-based browsers (MV3).

## Features

- **Live manual rename**: every keystroke updates the active tab's title; `Enter` finishes and closes the panel, `Esc` restores the value from when the field was focused, and the clear button returns to the page's own title.
- **Whole-window tab list**: rename any tab inline, clear an alias, jump to a tab, or filter tabs by alias, original title or address.
- **Automatic rules**: an advanced settings page where rules rename matching tabs by URL, domain or page title using contains, exact, starts with, ends with, wildcards (`*`, `?`) or regular expressions, with captures and template variables.
- **Manual aliases always win**: typing a name by hand overrides rules on that tab. Removing the alias suppresses rules on that tab until it navigates or reloads.
- **Light and dark theme**, following the system.
- **Three languages**: Spanish (default), English and Portuguese. The interface follows the browser UI language.

## Install

### Chromium-based browsers

1. Open the browser's extensions page (for example `chrome://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this folder (the repository root).
4. Pin Tabalias to the toolbar (puzzle icon → pin).

### Firefox-based browsers

The repository root is the Chromium package. Build the Firefox (Gecko) copy first — Node 20+, no dependencies:

```powershell
npm run build:firefox
```

This writes `dist/firefox/` with a Firefox MV3 manifest: an event page with ES modules instead of a service worker, the `menus` permission, Gecko add-on settings, and no Chromium-only permissions.

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and pick `dist/firefox/manifest.json` (or a zip of that folder).
3. For a persistent install, package and sign the folder through addons.mozilla.org or install it according to your browser's policy for unsigned add-ons:

```powershell
npx web-ext build --source-dir dist/firefox --artifacts-dir dist --overwrite-dest
```

After changing files, click **Reload** on the extensions page (Chromium-based) or reload the temporary add-on in `about:debugging` (Firefox-based). Reloading clears the session aliases; saved rules stay. The default shortcut is `Alt+R` (`Cmd+Shift+E` on macOS); change it in the browser's extension shortcut settings.

## Using the panel

Open the panel with the shortcut, the toolbar icon, or right-click a page → *Rename this tab with Tabalias…*.

### Current tab

The top field renames live. `Enter` closes the panel, `Esc` reverts to the alias the field had when it gained focus (a second `Esc` closes the panel). The ✕ clears the alias. Surrounding whitespace is collapsed automatically; aliases are capped at 80 characters.

The status line explains what is happening: manual alias, automatic rule applied, no alias (with a note when rules are suppressed on that tab), loading, suspended tab, browser-internal page, or a page that blocks title changes. To the right of *Current tab* you see the page's original title and favicon.

### Tab list

The tabs of the current window appear below in tab-strip order:

- **Pencil**: edit the alias inline without leaving the panel. `Enter` or blur confirms; `Esc` cancels. The reset button (shown when hovering an aliased row) removes the alias.
- **Click a row**: switch to that tab. Clicking the active row focuses the top editor.
- Aliased rows show the alias with a marker highlight and the page's original title underneath. Rows renamed by a rule carry a **Rule** badge (the active row explains it in the status line).
- **Search**: `Ctrl+F` (or `Cmd+F`) focuses the filter. It is case- and accent-insensitive and matches alias, original title and address. `Esc` clears the query; `↑`/`↓` move through the list.

## Automatic rules (advanced settings)

Click the gear in the panel header (or open the extension's options) to reach the settings page. The panel passes the active tab's URL and original title as test data.

- **Rename automatically**: master switch. Turning it off removes rule-based aliases from open tabs while leaving manual aliases untouched; rules can still be edited.
- **Your rules**: evaluated top to bottom; the **first active matching rule wins**. Each row has its own switch, move up/down buttons, an edit pencil and a delete button.
- **New rule / edit rule** opens inline with validation and a live preview against the test data. `Esc` or *Cancel* closes without saving.
- **Examples**: when the list is empty, four templates (Gmail inbox, Google Docs, YouTube, GitHub) create ready-to-edit rules.
- **Test rules**: enter a sample URL and page title to see which rule wins and what the resulting name would be, or why nothing matches. Test values are remembered in `localStorage`.
- **⋯ menu**: export rules to JSON, import rules from a file, or delete all rules. Important actions (adding an example, deleting, importing, deleting all) can be undone from the toast at the bottom.
- Changes are saved instantly to `chrome.storage.local` (`tabalias:rules`); the background script applies them right away to open and new tabs.

### Rule fields

| Field | Values |
| --- | --- |
| **Look in** | Full `Address (URL)`, `Domain` (without `www`) or `Page title` (the page's original title, not the alias). |
| **Match type** | `Contains`, `Exact match` (whole text), `Starts with`, `Ends with`, `Wildcards (*, ?)` or `Regular expression`. |
| **Pattern** | Text or pattern to match. Blank patterns are rejected. |
| **Case-sensitive** | Off by default, including for wildcards and regular expressions. |
| **Resulting name** | The alias, optionally with captures and variables. It is normalized (whitespace, trimmed, max 80 characters) like a manual alias. |

Limits: 200 rules, 500 characters per pattern and 160 per template. Regular expressions are JavaScript patterns without the global flag; invalid expressions are blocked by the editor and dropped on import.

### Pattern and alias syntax

| Syntax | Where | Meaning |
| --- | --- | --- |
| `*` | Wildcards | Any text, including empty. Each `*` becomes a capture: `$1`, `$2`… |
| `?` | Wildcards | Exactly one character; also captured. |
| `\*`, `\?`, `\\` | Wildcards | Literal `*`, `?` and `\`. Every other regex metacharacter is literal in wildcard mode. |
| `(…)` | Regular expression | Capture groups available as `$1`…`$9`. |
| `$0` | Any match type | Matched text: the whole text for *Exact match*, the found substring for *Contains*, *Starts with* and *Ends with*, and the full match for wildcards or regex. |
| `$1`…`$9` | Wildcards / regex | Captures for each `*`/`?` or each `(…)` group. |
| `$$` | Resulting name | Writes a literal dollar sign. |
| `{title}` | Resulting name | The page's original title. Rules using `{title}` wait until the title is known. |
| `{host}` | Resulting name | Domain without `www`. |
| `{url}` | Resulting name | Full address. |

Examples:

- `URL` · `Contains` · `mail.google.com` → `Mail`.
- `URL` · `Wildcards` · `*://*.github.com/*` → `GitHub · $2/$3` (`*` captures scheme, subdomain and path).
- `Page title` · `Regular expression` · `^\((\d+)\) (.*?) — YouTube$` → `YouTube $1 · $2`.
- `URL` · `Contains` · `/chat` → `Chat on {host}`.
- `Domain` · `Exact match` · `github.com` → `GitHub`.

If the resulting name is empty after normalization (for example, a template containing only `{title}` on a title-less page), that rule is skipped and the next rule is tried.

### Import and export

- **Export** downloads `tabalias-rules.json` (`tabalias-reglas.json` in Spanish, `tabalias-regras.json` in Portuguese) with `{ app: "Tabalias", version: 1, enabled, rules }`.
- **Import** accepts that document, an object `{ rules: [...] }` or a plain array of rules. Invalid rules (blank pattern or name, broken regular expressions) are dropped and the current master-switch state is kept. If no valid rule remains, Tabalias reports it and changes nothing. Import and delete-all can both be undone.

### Evaluation, manual priority and suppression

- **Manual aliases win**: typing an alias by hand (in the panel or in an inline row editor) marks that tab as manual, and rules never overwrite it — not when rules are edited, added or paused.
- **Removing an alias** (✕) suppresses automatic rules on that tab until it navigates or reloads. Page title changes (counters, SPAs) do not re-enable rules while suppressed; the next navigation or reload does. Typing a new manual alias clears the suppression.
- **When rules run**: when a tab opens or navigates, when its original title loads or changes, when a suspended tab wakes up, when rules are saved or changed, and after the extension reloads. URL and domain rules apply early during load; title rules and templates using `{title}` wait for the title and re-evaluate when the page updates it.
- **Pausing rules**: with the master switch off, rule-based aliases are removed from tabs; manual aliases stay. Re-enabling re-evaluates every tab.
- **Invalid or empty results**: invalid regex rules are discarded; a matching rule that produces an empty alias falls through to the next rule.

## How it behaves

- **Aliases belong to the tab**: a manual alias follows the tab across reloads, navigation and back/forward, and disappears when the tab closes. Aliases live in `chrome.storage.session` (exposed as `browser.storage.session` in Firefox-based browsers); rules live in `chrome.storage.local` and survive browser restarts and extension reloads.
- **Dynamic titles**: if a page rewrites its own title (Gmail, YouTube, counters, SPAs), Tabalias notices, remembers the new native title and re-applies the alias or re-evaluates rules. Clearing an alias restores the latest real title, not necessarily the initial one.
- **Pages without `<title>`**: Tabalias waits until HTML parsing finishes before creating a provisional title and removes it when the alias is cleared, so no duplicate `<title>` elements are left behind. If the page adds its own title later, the provisional element is replaced by the real one.
- **Suspended tabs**: rules and aliases can be stored for discarded tabs and are applied when they wake up. If the browser assigns a new tab id while discarding, the alias and suppression state migrate with it.
- **Browser-internal pages** (`chrome://`, `brave://`, `about:`, `moz-extension://`, extension stores, `file://` without permission): the native title cannot be changed. The alias is stored and shown in Tabalias with a warning in the status line.
- **Language**: the interface follows the browser UI language — Spanish, English or Portuguese; other languages fall back to Spanish.
- **Theme**: light or dark following the system, including the settings page.

## Permissions and privacy

| Permission | Why it is needed |
| --- | --- |
| `tabs` | Read title, URL, favicon and state of tabs; open settings and activate tabs. |
| `storage` | Keep session aliases (`session`) and rules (`local`). |
| `scripting` + `<all_urls>` | Inject the title controller into pages and restore it after an extension reload. |
| `contextMenus` (Chromium build) / `menus` (Firefox build) | The *Rename this tab with Tabalias…* context-menu entry. |
| `favicon` (Chromium build only) | Tab icons from the browser cache (`_favicon`). The Firefox build uses the favicons exposed by the tabs API instead. |

No analytics, no third-party requests and no remote content. Neither aliases nor rules leave the machine.

## Project structure

| File | Purpose |
| --- | --- |
| `manifest.json` | Chromium MV3 manifest: permissions, action, shortcut, content script, service worker and `options_ui`. |
| `scripts/build-firefox.mjs` | Builds the Firefox (Gecko) MV3 package in `dist/firefox/` and converts the manifest. |
| `background.js` | Alias table (`seq`, `aliases`, `suppressed`), rule evaluation, revisions, injection, tab events, context menu and `openPopup`. Runs as a service worker in Chromium and as an event page in Firefox. |
| `content.js` | `document.title` controller: observes only `<title>` and `<head>` (never the whole DOM) and reports the page's original title. |
| `lib/api.js` | Cross-browser API handle (`browser` in Firefox-based browsers, `chrome` in Chromium-based ones) and Gecko detection. |
| `lib/core.js` | Pure tab helpers: normalization, filtering, URL checks, titles, revisions. |
| `lib/rules.js` | Pure rule engine: normalization, wildcard/regex compilation, captures, template variables, priority and evaluation. |
| `lib/protocol.js` | Message names and storage keys. |
| `popup/` | Toolbar panel (dependency-free HTML, CSS and JS). |
| `options/` | Advanced rules settings page (dependency-free HTML, CSS and JS). |
| `_locales/` | Interface strings in Spanish (`es`), English (`en`) and Portuguese (`pt`). |
| `icons/`, `assets/icon.svg` | 16/32/48/128 px icons and the source SVG. |
| `fonts/` | Instrument Sans variable font (Latin subset) and `OFL.txt`. |
| `tests/` | Unit and static tests using `node --test`. |

## Development and testing

```powershell
npm test                # Node 20+; no dependencies
npm run build:firefox   # writes dist/firefox/
```

- `tests/core.test.mjs`: normalization, search, URL detection, titles and revisions.
- `tests/rules.test.mjs`: rule normalization and limits, match types, wildcards with captures and escapes, regular expressions, templates (`$0`…`$9`, `{title}`, `{host}`, `{url}`, `$$`), priority and invalid rules.
- `tests/static.test.mjs`: Chromium manifest and Firefox manifest conversion, referenced files, Chrome/Firefox text limits, locale parity across `es`/`en`/`pt`, UI key coverage for both the panel and the settings page, and MV3 CSP compliance for both HTML pages.

End-to-end tests run with Playwright on Chromium 159 (442 checks: live rename, `Enter`/`Esc`, inline editing, search, reloads, navigation, SPAs, title-less pages, SVG titles, discarded tabs, browser-internal pages, light/dark themes, the complete settings page with create/edit/validation/reorder/delete/undo, master switch, live test panel, export/import/delete all, and rules integration with the panel). In one Chromium test environment, a programmatically reopened action popup can occasionally be dismissed when Windows moves focus away; this is a test-environment quirk, not an extension bug.

Firefox-based support is verified with Selenium + geckodriver on Firefox 162 using the built Gecko package (37 checks): background messaging, content-script title control, automatic rules (contains, glob, regex, captures, priority), dynamic title updates, SPA `pushState`, alias reset with rule suppression and reload re-application, plus real popup and options page rendering. `web-ext lint` reports 0 errors and 0 warnings on the Firefox build. The interface was also checked in English (`--lang=en-US`), Portuguese (`--lang=pt-BR`) and at 900/600/480 px viewport widths.

## Credits

- **Instrument Sans** — variable font, Latin subset, licensed under the SIL Open Font License 1.1 (`fonts/OFL.txt`).
- **Icons** — adapted from [Lucide](https://lucide.dev), ISC License (`assets/lucide-LICENSE.txt`).