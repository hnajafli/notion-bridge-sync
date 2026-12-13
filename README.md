<p align="center">
  <img src="docs/images/banner.png" alt="Notion Bridge: two-way sync between Obsidian and Notion that keeps your formatting" width="100%">
</p>

<p align="center">
  <a href="https://github.com/hnajafli/notion-bridge-sync/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/hnajafli/notion-bridge-sync?style=flat-square&color=7148e8&label=release"></a>
  <a href="https://github.com/hnajafli/notion-bridge-sync/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/hnajafli/notion-bridge-sync/total?style=flat-square&color=7148e8"></a>
  <a href="https://github.com/hnajafli/notion-bridge-sync/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/hnajafli/notion-bridge-sync/ci.yml?branch=main&style=flat-square&label=tests"></a>
  <img alt="Desktop and mobile" src="https://img.shields.io/badge/desktop%20%26%20mobile-supported-44cf6e?style=flat-square">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
</p>

**Notion Bridge** keeps an Obsidian vault and a Notion workspace in step, in both directions. Write in whichever app you have open, and your callouts, colors, toggles, columns, tables, images and links look right on the other side.

The plugin never rewrites a whole page. After the first sync it only touches the blocks you actually changed, so Notion comments, block links and images stay where they were, and the Markdown in your vault stays exactly as you wrote it.

<p align="center">
  <img src="docs/images/overview.png" alt="The sync overview in the right sidebar lists notes that changed in Obsidian, in Notion or on both sides, notes only in Obsidian and pages only in Notion" width="100%">
</p>

## Highlights

- **Your formatting survives the trip.** Callouts become colored Notion callouts, foldable callouts become toggles, multi-column layouts become columns, colored table cells, highlights, colored text and headings keep their colors. Coming back from Notion, they turn into the same Obsidian syntax.
- **Only changed blocks are sent.** Pushes are minimal in-place edits; pulls rewrite only the blocks that changed in Notion. Untouched blocks keep their exact source on both sides.
- **Real merging.** Edited the same note in both apps? Changes to different blocks are merged automatically. You are asked only about blocks that changed differently on both sides, and you see them side by side.
- **You decide where things go.** Push a new note to the same path, to a page you pick, into an existing page, or to a new Notion path you type: missing pages are created. Pull pages into any folder, including a new one.
- **Automatic sync, like a sync service.** Every few minutes: changed notes and pages go both ways, new notes appear in Notion at the same path, new Notion pages appear in the matching vault folder.
- **No clutter in your notes.** The plugin does not add properties to your notes. Links between notes and pages live in the plugin's own data and follow renames and moves.
- **Safe by default.** Every note and page is backed up before it is overwritten. Nothing is ever deleted on either side. Conflicts never resolve silently.
- **Desktop and mobile.** Uses only Obsidian's APIs, no Node.js. Your Notion token stays in Obsidian's secret storage.

## Tour

### Choose, or create, the place in Notion

Push a note that is not in Notion yet and pick where it goes. Type a path such as `Projects/Homelab/Runbooks` and the preview shows what exists (✓) and what will be created (＋). Optionally remember the choice for the whole folder.

<p align="center"><img src="docs/images/choose-place.png" alt="Dialog for choosing where a new note goes in Notion, with a typed path and a live preview of existing and new pages" width="100%"></p>

### Both sides changed? Merge them

The conflict dialog shows both versions in Obsidian syntax. **Merge both** combines changes block by block, and only blocks changed differently on both sides need a decision.

<p align="center"><img src="docs/images/conflict.png" alt="Conflict dialog with the Obsidian and Notion versions side by side and a Merge both button" width="100%"></p>

<p align="center"><img src="docs/images/merge-blocks.png" alt="Per-block choice for a block that changed differently in Obsidian and in Notion" width="100%"></p>

### Pull any page into any folder

Search your workspace, select pages (with or without their sub pages), and put them where Notion has them or in a folder you choose. Type a path that does not exist yet and it is created.

<p align="center"><img src="docs/images/pull-pick.png" alt="Pull dialog with selected Notion pages and the Where in Obsidian option" width="100%"></p>

<p align="center"><img src="docs/images/pull-folder.png" alt="Folder picker offering to create the folder Reading/2027 plans" width="72%"></p>

### Everywhere you need it

Right-click a note or folder, use the command palette, the ribbon menu, or the status bar (`Notion ●` in sync, `◐` changed in Obsidian, `○` not linked).

<p align="center"><img src="docs/images/context-menu.png" alt="File menu with Notion: Sync, Push, Pull and Open page" width="45%">&nbsp;&nbsp;<img src="docs/images/settings-auto.png" alt="Automatic sync settings" width="52%"></p>

<sub>Screenshots show the plugin's own interface code in a demo vault with the default dark theme.</sub>

## What converts to what

| In Obsidian | In Notion |
| --- | --- |
| `> [!tip] Title` and every other callout type, emoji titles, `\|red`-style color tokens | Callout with icon and background color |
| `> [!note]+ Title` / `> [!faq]- Title` (foldable callouts) | Toggle (colored for colored callout types) |
| `> [!quote\|bg-purple]`, `> [!quote\|green bg]` | Colored quote |
| `%% col-start %% … %% col-break:40 %% … %% col-end %%`, `> [!cols]` | Columns, with their width ratios |
| Tables, including colored cells (`<span class="ptb" style="background:#…">`), column widths and `<br>` | Tables with cell colors and line breaks |
| `==highlight==`, `<span style="color:#…">`, `<u>`, `<mark>`, `<font>` | Notion text and background colors |
| `## <span style="color:…">Heading</span>` | Colored heading |
| `![[image.png\|Caption]]`, PDFs, audio, video | Uploaded file with caption |
| `[[Note]]`, `[[Note\|alias]]` | Page mention (for synced notes) |
| `$…$`, `$$…$$`, Mermaid, code blocks with language, task lists | The same |
| Front matter of notes that are database rows | Database properties |

Notion blocks with no Obsidian counterpart (table of contents, linked database views, synced block references) are kept in your note as a hidden `%%notion-raw … %%` comment and left untouched in Notion.

## Getting started

### 1. Install

- **From Community plugins:** search for *Notion Bridge* in *Settings → Community plugins → Browse* (once the plugin is listed).
- **Manually:** download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/hnajafli/notion-bridge-sync/releases/latest) into `<vault>/.obsidian/plugins/notion-bridge-sync/`, then enable *Notion Bridge* under *Community plugins*.
- **With BRAT:** add `hnajafli/notion-bridge-sync` to [BRAT](https://github.com/TfTHacker/obsidian42-brat) to get updates before they reach the directory.

### 2. Connect Notion

1. Open [notion.so/profile/integrations](https://www.notion.so/profile/integrations) → **New integration** → type **Internal**. Allow *Read content*, *Update content* and *Insert content*, then copy the secret.
2. In Notion, open each top-level page you want to sync and add the integration under **••• → Connections**. Sub pages inherit access.
3. In Obsidian, open *Settings → Notion Bridge*, paste the secret and press **Test**.

### 3. Map your vault

- **Vault root is:** *Workspace top level* if your top-level vault folders match top-level Notion pages (`Projects` ↔ `Projects`), or *One Notion page* to keep the whole vault under a single page.
- **Fallback parent page:** where new top-level folders go in workspace mode. The Notion API cannot create pages at the top of a workspace, so they are created here.
- **New notes go:** *Ask me each time* (default), *Same place as in the vault*, or *Always under one page*.

### 4. First sync

Already have the same notes on both sides? Run **Link existing notes with Notion pages (no changes)** once. It pairs notes and pages by location and name without touching any content. Then open the **sync overview** from the ribbon to see what is only in Obsidian, only in Notion, or changed, and act on any selection.

## Commands

| Command | What it does |
| --- | --- |
| Sync current note (auto direction) | Pushes, pulls or merges, whichever is needed |
| Push current note to Notion / Pull current note from Notion | One direction, with conflict protection |
| Push current note to a chosen place in Notion… | Choose a page, an existing page, or a new path |
| Push current note into an existing Notion page… / Pull a Notion page into current note… | Pair a note with a page of your choice, even an empty note |
| Push a folder to Notion… / Push whole vault to Notion | Bulk push; unchanged notes are skipped |
| Pull Notion pages… / Pull whole Notion workspace | Bulk pull, optionally into a folder you choose or create |
| Choose the Notion page for this note's folder… | Send every new note from a folder to one page |
| Open sync overview | Side panel with every note and page and its state |
| Run automatic sync now | One automatic sync pass on demand |
| Link existing notes with Notion pages (no changes) | Pair same-named notes and pages without changing anything |
| Force push / Force pull current note | Overwrite the other side (a backup is kept) |
| Open current note in Notion, Show sync status, Unlink current note, Show sync log | Utilities |

No command has a default hotkey; assign your own under *Settings → Hotkeys*.

## Automatic sync

Turn on **Sync automatically** in the settings. Every few minutes (1 to 60):

- Linked notes changed on one side are updated on the other.
- A new note at `a/b/note.md` is created in Notion under `a › b`. Missing pages for `a` and `b` are created.
- A new Notion page at `a › b › page` is pulled to `a/b/page.md`. Missing folders are created.
- If both sides changed, they are merged. Blocks changed differently on both sides are left for you, and a notice points to the overview.
- The note you are typing in right now is left alone until you pause.
- Notes and pages created before you turned automatic sync on are not touched unless you allow it. Use the overview for them.

## How it stays exact

After each sync the plugin stores, per page, how every Obsidian block maps to Notion blocks. On the next sync it:

1. Reuses the exact Obsidian text of every block that did not change in Notion, and the exact Notion blocks for every block that did not change in Obsidian.
2. Turns the remaining differences into the smallest set of non-overlapping `update_content` edits, so Notion keeps block IDs, comments and attachments.
3. Merges with a three-way comparison against the last synced state when both sides changed.

The test suite pushes a demo vault to a simulated Notion API that rejects malformed requests the way the real one does, then pulls it back: every note has to come back byte for byte identical. During development the same check ran on a real vault of more than 100 heavily customized notes. A further 3000 randomized edit sequences check that the minimal edits always produce the intended page.

## Good to know

- Some Obsidian-only details (Dataview queries, image sizes like `|300`, merged table cells, custom callout types) look simpler in Notion. They stay as they are in Obsidian.
- Renaming a note renames the Notion page. Moving a note keeps the link, but the page stays where it is in Notion, because the API cannot move pages.
- Notion allows about 3 requests per second, so the first sync of a large vault takes a few minutes. Later syncs only send what changed.
- Files larger than your Notion plan's upload limit are left as a `📎 file name` line in Notion.
- The interface is available in English and Azerbaijani, and follows Obsidian's language by default.

## Privacy, network use and data

- **Account required:** a Notion account and an internal integration token you create yourself.
- **Network use:** the plugin talks only to the official Notion API (`api.notion.com`) and downloads files from the signed file links Notion returns for your own pages. There is no other server, no analytics and no telemetry.
- **Your token** is stored in Obsidian's secret storage (Obsidian 1.11.4 or later); on older versions it is kept in the plugin's `data.json`.
- **Local data:** settings and note–page links in `data.json`; the last synced state of each page in the plugin's `state` folder (or a vault folder you choose); backups in `backups` for 14 days by default. Everything stays on your device.
- **No payments**, ads or paid tiers.

## Development

```bash
npm install
npm run build   # type-checks and bundles main.js
npm run lint    # eslint-plugin-obsidianmd, the rules used by Obsidian's plugin review
npm test        # unit, end-to-end and round-trip tests
```

```
src/core/     Markdown parser for both dialects, converters, color palette, block alignment
src/notion/   Notion REST client: markdown endpoints, file uploads, rate limiting, retries
src/sync/     Sync engine: push, pull, merge, minimal edits, links, state, automatic sync
src/ui/       Dialogs and the sync overview
test/         Simulated Notion API, end-to-end scenarios, randomized edit tests, demo vault
```

The sync engine in `src/core` and `src/sync` does not depend on Obsidian. Everything it needs from the app goes through one small `VaultPort` interface.

Issues and pull requests are welcome. Please include the sync log (*Show sync log*) when you report a problem, and remove anything private first.

## License

[MIT](LICENSE) © Huseyn Najafli

Notion Bridge is an independent project. It is not affiliated with or endorsed by Notion Labs, Inc. or the makers of Obsidian. "Notion" and "Obsidian" are trademarks of their respective owners.
