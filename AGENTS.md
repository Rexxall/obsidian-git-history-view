# AGENTS.md

Constraints for anyone changing this repository, coding agents included. Setup and commands are in [CONTRIBUTING.md](.github/CONTRIBUTING.md), the release flow in [RELEASING.md](docs/RELEASING.md). This page lists what the code does not tell you on its own.

Keep the repository root to what a visitor or a tool needs there: source in `src/`, tests in `tests/`, scripts and tool configuration in `tools/`, documents in `docs/`.

## A change is done when

- `npm run lint`, `npm test`, `node tools/docs-sync.mjs --check` and `npm run build` all exit 0. These are the CI steps. Git must be installed: the integration tests create throwaway repositories.
- `git diff --exit-code -- styles.css` is clean afterwards. CI fails when the committed `styles.css` differs from the build.

## Generated files

- `styles.css` is built from `src/styles/*.css` by `tools/build-styles.mjs` (`npm run styles`; `npm test` runs it first). Edit the sources and commit the rebuilt `styles.css` with them.
- `src/styles/ap-signature.css` is the same file in several plugins. Do not edit it here.
- `main.js` and `dist/` are build output and are ignored by Git.
- README text between `<!-- DOCS-SYNC:START key -->` and `<!-- DOCS-SYNC:END -->` comes from `manifest.json`. Run `node tools/docs-sync.mjs` instead of editing it.

## Git and the network

- The plugin only reads Git and never commits for the user. Do not add a Git command that writes: no `commit`, `add`, `checkout`, `reset`, `stash`, `gc` or config changes.
- Every Git call goes through `src/git/git-client.ts`, which sets a timeout, `GIT_OPTIONAL_LOCKS=0` and `GIT_NO_LAZY_FETCH=1`. Do not spawn Git anywhere else.
- No network access of any kind. Open an issue before any change that would alter that promise.
- A change that adds a new kind of file or Git access also updates the *What the plugin touches* table in every README.

## Writing to notes

- Writes go through `vault.process` and compare the note with what the user previewed; if it changed in between, the write stops (`ConcurrentNoteChangeError` in `src/restore/restore-service.ts`). The undo snapshot is stored before the write. A new write path follows the same pattern: preview, compare, undoable.
- Never overwrite a note the user did not choose to restore. Copies and restored deleted notes are created as new files.

## Startup and responsiveness

- `onload` only registers views, commands and settings. Anything that runs Git, reads many files or renders waits for `workspace.onLayoutReady` or for first use. The release check (`npm run measure:startup`, RELEASING.md step 8) fails when the median `onload` is over 50 ms or a `git` process starts before the layout is ready.
- The `file-open`, `active-leaf-change`, `modify` and `rename` handlers run on every note switch and save. Keep each to a few milliseconds: debounce, update only the part that changed, never redraw a whole list.
- Async results must check they still belong to the current note before rendering. `tests/detail-view-race.test.ts` and `tests/knowledge-trace-view-race.test.ts` cover this.
- Register events, intervals and DOM listeners with `registerEvent`, `registerInterval` and `registerDomEvent`, so unloading cleans them up.

## Interface

- Colours, radii and spacing come from Obsidian's CSS variables. Styles apply only inside the plugin's own views, dialogs and settings.
- Respect *Reduce motion* (`prefers-reduced-motion`) and *Reduce transparency* for any new animation or translucent surface.
- Nothing opens a modal or a new tab on startup or after an update. Help belongs in empty states, commands and settings.
- The styles use no `:has()`. Keep it that way: on a large ancestor such as `.markdown-preview-view` it slows every note, not only the plugin's.

## Language

- Every user-facing string goes through `tr(zh, en)` from `src/i18n.ts`: Chinese first, then English. `tests/english-interface.test.ts` checks the English interface.
- The README exists in English, Chinese and Japanese (`README.md`, `README_zh.md`, `README.ja.md`). Change all three together.

## Releases and privacy

- The maintainer releases. Do not change the version in `package.json`, `package-lock.json`, `manifest.json` or `versions.json`, add a version section to `CHANGELOG.md`, create a tag or push. Pushing a tag publishes a release.
- No absolute home paths, real names, credentials or real note content in code, tests, fixtures or screenshots. Test notes are made up.
