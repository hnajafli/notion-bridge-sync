# Changelog

## 1.2.1

- Requires Obsidian 1.8.7 or later (the APIs the plugin uses, as checked by the community directory review).
- The interface language follows Obsidian's language through `getLanguage()`.

## 1.2.0

- Push to a new Notion path: type `Projects/Homelab/Runbooks` in the "Where should it go?" dialog. A live preview shows which pages exist and which will be created, with suggestions for existing pages. Missing pages are created once and reused.
- Pull into any vault folder, including a new path that is created on the fly. Sub pages nest below the pulled page.
- The conflict dialog shows the Notion side in Obsidian syntax, so both versions read alike.
- Settings show the chosen root, fallback and default pages by name.
- Styled sync overview panel and quieter page rows in the destination dialog.
- Passes `eslint-plugin-obsidianmd` (the rules used by Obsidian's plugin review) with no errors.

## 1.1.0

- Sync overview panel: notes only in Obsidian, pages only in Notion, and the state of every linked note.
- Choose where a new note goes in Notion, and remember it per folder.
- Push a note into an existing page, or pull any page into any note, including an empty one.
- Block-level three-way merge when both sides changed.
- Automatic sync with mirrored paths on both sides.
- Notes no longer get `notion-id` / `notion-url` properties. Links live in the plugin's data and follow renames, moves and deletions; existing properties are migrated automatically.
- Fixed: creating an empty page sent `markdown_version` without `markdown`, which Notion rejects.

## 1.0.0

- First version: two-way sync of notes, folders, the whole vault or the whole workspace, with formatting kept on both sides and minimal block-level edits.
