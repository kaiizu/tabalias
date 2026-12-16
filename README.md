<p align="center">
  <img src="icons/icon128.png" alt="Tabalias icon" width="72" height="72">
</p>

<h1 align="center">Tabalias</h1>

<p align="center">
  Rename tabs in Chromium-based and Firefox-based browsers, by hand or with automatic rules.
</p>

Tabalias gives tabs aliases that survive reloads and navigation and restores the
page's original title when you clear one. Rules can rename tabs automatically by
URL, domain or page title.

## Features

- Rename the current tab live from the panel: `Enter` closes it, `Esc` reverts to
  the previous name, and `✕` restores the original title.
- Rename tabs inline from the window's tab list, search with `Ctrl+F` / `Cmd+F`
  (alias, original title or URL), and jump between tabs with a click.
- Automatic rules with contains, exact, starts with, ends with, wildcards (`*`,
  `?`) or JavaScript regular expressions, plus captures and template variables.
- Manual aliases always take priority over rules.
- Light/dark theme and Spanish, English and Portuguese UI, following the browser
  language. No analytics, accounts or remote requests.

## Install

**Chromium-based** (Chromium 127+): open the extensions page
(`chrome://extensions`), enable **Developer mode**, click **Load unpacked** and
pick this folder. Pin Tabalias from the puzzle menu.

**Firefox-based** (Firefox 142+): build the Gecko package with Node 20+ (no
dependencies) and load it temporarily from `about:debugging#/runtime/this-firefox`
→ **Load Temporary Add-on…** → `dist/firefox/manifest.json`.

```powershell
npm run build:firefox    # writes dist/firefox/
npx web-ext build --source-dir dist/firefox --artifacts-dir dist --overwrite-dest
```

Reloading the extension clears session aliases; saved rules stay. The default
shortcut is `Alt+R` (`Cmd+Shift+E` on macOS), configurable in the browser's
extension shortcut settings. Right-clicking a page also offers
*Rename this tab with Tabalias…*.

## Usage

The panel opens from the shortcut, the toolbar icon or the context menu. The top
field renames the current tab live; aliases are trimmed, whitespace-collapsed and
capped at 80 characters. Below it, tabs from the current window are listed in tab
strip order: the pencil edits an alias inline (`Enter` or blur saves, `Esc`
cancels), the hover reset button removes it, and aliased rows show the original
title underneath. Rows renamed by a rule carry a **Rule** badge. The gear opens
the rules settings.

## Rules

Rules are evaluated top to bottom; the first active match wins. The settings page
has a live test panel, example templates, per-rule switches, reordering, editing,
deletion with undo, JSON export/import, delete-all and a master switch. Changes
apply to open and new tabs immediately.

| Field | Values |
| --- | --- |
| Look in | Full URL, domain (without `www`) or page title (the original title). |
| Match type | Contains, exact match, starts with, ends with, wildcards or regular expression. |
| Pattern | Text or pattern; blank patterns are rejected. |
| Case-sensitive | Off by default. |
| Resulting name | Alias built from captures and variables. |

Limits: 200 rules, 500 characters per pattern, 160 per template. Invalid regular
expressions are rejected by the editor and dropped on import.

| Syntax | Where | Meaning |
| --- | --- | --- |
| `*`, `?` | Wildcards | Any text / one character; each becomes a capture. `\*`, `\?`, `\\` are literals. |
| `(…)` | Regex | Capture groups. |
| `$0`, `$1`…`$9` | Name | Matched text and captures (wildcard captures or regex groups). |
| `$$` | Name | Literal dollar sign. |
| `{title}`, `{host}`, `{url}` | Name | Original page title, domain without `www`, full address. |

Examples:

- URL contains `mail.google.com` → `Mail`
- URL wildcard `*://*.github.com/*` → `GitHub · $2/$3`
- Page title regex `^\((\d+)\) (.*?) — YouTube$` → `YouTube $1 · $2`
- URL contains `/chat` → `Chat on {host}`

If a rule's result is empty it is skipped and the next rule is tried. If a page
rewrites `document.title` (SPAs, counters), the alias stays and the latest native
title is restored when cleared. Pages without `<title>` get a temporary one that
is removed on clear. Browser-internal pages (`chrome://`, `about:`, extension
pages, `file://` without permission) can't change their native title; Tabalias
keeps the alias in its own list with a warning.

**Lifetime and priority:** aliases belong to the tab and live in
`chrome.storage.session`; they disappear when the tab closes or the browser exits.
Rules live in `chrome.storage.local` and persist. Typing a manual alias blocks
rules on that tab; clearing an alias suppresses rules there until the tab navigates
or reloads.

## Permissions

`tabs`, `storage`, `scripting` + `<all_urls>` and `contextMenus` (`menus` in the
Firefox build), plus `favicon` in the Chromium build only (`_favicon`; Firefox uses
the tabs API favicon). Nothing leaves the machine.

## Development

```powershell
npm test                # 20 unit/static tests, no dependencies
npm run build:firefox   # Gecko package in dist/firefox/
```

The root folder is the Chromium package; `scripts/build-firefox.mjs` produces the
Gecko one. End-to-end tests run with Playwright on Chromium 159 (442 checks) and
with Selenium/geckodriver on Firefox 162 (37 checks covering messaging, title
handling, rules, dynamic titles, SPAs, suppression and reload). `web-ext lint`
reports no errors or warnings on the Firefox build.

## Credits

- Instrument Sans, SIL Open Font License 1.1 (`fonts/OFL.txt`).
- Icons adapted from [Lucide](https://lucide.dev), ISC License (`assets/lucide-LICENSE.txt`).

Tabalias is an independent project, not affiliated with the Chromium or Firefox projects.