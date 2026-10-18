# Backlinks Magic

Linked references the way Logseq shows them, in Obsidian.

Obsidian's backlinks pane shows a line of plain text around each link. Logseq shows the whole block: the bullet with its children, the path of parent bullets above it, and you can edit it right there. This plugin shows linked references that way, under each note and in a **Linked references** view in the right sidebar.

## What it does

- **Whole blocks.** A reference in a list item shows the item with its children. A reference in a heading shows the whole section. A reference inside a block that is already shown is not listed twice.
- **Breadcrumbs.** Each block shows the headings and parent bullets it sits under. Click one to widen the block to that level. Cmd/Ctrl-click opens the note there.
- **Logseq-style folding.** Children are open one level deep (configurable). Deeper levels collapse behind `…`. Items on the way to a reference are always open.
- **Edit in place.** Click a block to edit its Markdown and write it back to the note. Cmd/Ctrl+Enter saves, Esc cancels, clicking elsewhere saves. If the note changed in the meantime and the block can't be found, nothing is written.
- **Live Markdown.** Links open and show hover previews, tasks can be ticked.
- **Filters.** Include or exclude references by the pages and tags they mention, or by the note they are in (click to include, shift-click to exclude).
- **Order.** Pages first, most recently modified first. Daily notes after them, newest first. Properties that link to the note are listed too.
- **Unlinked references.** Plain-text mentions of the note's name or aliases, shown as blocks, with a **Link** button.

The references show at the bottom of each note, in Live Preview, source mode and Reading view. Turn this off with **Show linked references under notes** in the settings.

The sidebar view follows the active note. Open it from the ribbon or with the **Open linked references** command.

## Development

```bash
npm install
npm run dev
```

`npm run dev` rebuilds `main.js` on every change. For a test vault, copy or symlink `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/backlinks-magic/` and reload the plugin. A `test-vault/` folder in the repo root is git-ignored for this.

```bash
npm run build
npm run lint
```

Releases: bump the version with `npm version patch` (updates `manifest.json` and `versions.json`), push the tag, and the release workflow builds and drafts a GitHub release.

## Credits

Started as a fork of [Roam Backlinks](https://github.com/MatsuriMW/roam-backlinks) by MatsuriMW. The block model (list item subtrees, breadcrumbs, folding, the guarded write-back) is ported from it. The rest is a rewrite with its own view instead of patching Obsidian's backlinks pane.

## License

[MIT](LICENSE)
