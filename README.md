<p align="right"><a href="README_zh.md">中文</a> · <a href="README.ja.md">日本語</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.png">
  <img src="assets/readme/hero-light.png" width="100%" alt="Git Note History: stacked pages; the top one is the history sidebar's content trail for a deleted sentence, showing when it first appeared, when it was last present (0321c1f) and which commit deleted it, with a Restore this paragraph button.">
</picture>

<p align="center"><a href="https://community.obsidian.md/plugins/git-note-history"><b>Install from Obsidian</b></a> · <a href="https://rexxall.github.io/git-note-history/">See how it works</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/demo-dark.svg">
  <img src="assets/readme/demo-light.svg" width="100%" alt="Three steps in Git Note History: a search for a deleted sentence shows when it appeared and which commit removed it; the commit that removed it, with the sentence in red; the paragraph put back in its old place, with a preview before anything is written.">
</picture>

<p align="center"><b>For vaults already kept in Git.</b> It finds what Git has saved, so edits from before your vault was in Git are not there. New to Git? <a href="https://community.obsidian.md/plugins/obsidian-git">Obsidian Git</a> can commit your vault on a schedule.</p>

| When this happens | What you do |
|---|---|
| You remember a few words of something you wrote, and search finds nothing | Open that note and type them into the history sidebar. It shows when the text appeared and which commit removed it. |
| Every commit is called `vault backup` | Each version row quotes a sentence it added or removed. |
| You want one paragraph back, not the whole old file | When the plugin can uniquely identify the original position, **Restore this paragraph** lets you preview the change and put the paragraph back. You can undo it afterward. |

## Start in three steps

1. Install **Git Note History** from *Settings → Community plugins → Browse* and enable it.
2. Open a note and click the clock icon in the ribbon.
3. Type a few words you remember into *Search versions or past content*, or pick a version and choose *Compare with current*.

No Git yet? Run **See an example (no repository needed)** from the command palette.

**Needs** Obsidian <!-- DOCS-SYNC:START min -->1.13<!-- DOCS-SYNC:END -->+ on desktop, Git installed, and a vault inside a Git repository. **Costs** nothing: no account, no network, no telemetry. Browsing history only reads Git; the plugin never commits for you.

## Everything else

<details>
<summary><b>Use it from your AI agent</b></summary>

[`skills/git-note-history/`](skills/git-note-history/) contains instructions for using this plugin from an agent.
Copy the whole folder into `~/.claude/skills/` for Claude Code or `~/.codex/skills/` for Codex.
In Obsidian desktop, enable **Settings → General → Command line interface**.

</details>

<details>
<summary><b>Something not working?</b></summary>

Something not working? [Copy a fix-it prompt](docs/troubleshooting.md) for your AI assistant.

</details>

<details>
<summary><b>Every feature</b></summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/restore-dark.png">
  <img src="assets/readme/restore-light.png" width="100%" alt="The restore preview lists every structure change and the links that would be removed before anything is written.">
</picture>

- **Timeline** of the current note in the right sidebar, grouped by day, with `+/-` counts and milestones you name yourself (*sent*, *submitted*, *confirmed*). Each row shows the sentence that version added or removed, so even an auto-backup history (*vault backup: …*) tells you which version holds what, and the version that matches the note says *Same as now*. The arrow keys move through the rows. Pick a version, then *Compare with current* or *Restore this version* from the bar at the bottom.
- **Compare** any two versions: side by side, unified diff, rendered Markdown changes, two previews, or a structure view that understands properties, headings, lists, tasks, tables, callouts, code and wiki links. Changed words are marked inside each line, Chinese and Japanese included. A narrow pane switches to the unified diff by itself.
- **Restore one part.** Bring back a paragraph, a change block, or several blocks collected from different versions, after a preview that shows the merged result and any links that would break.
- **Safe writes.** Right before writing, the note is compared with what you saw; if it changed in between, the restore stops. Every restore can be undone (12 steps), and undo also stops if you have edited since.
- **Conflict resolver** for Git merge conflicts in a note, three panes, writes only the working file. If a line of your text looks just like Git's conflict markers and the two cannot be told apart, it offers whole versions instead of splitting the note.
- **Paragraph history** for the paragraph under the cursor, including versions where it was later deleted.
- **Search old content** : find a sentence and see when it appeared and when it was removed. If the plugin can uniquely identify where the paragraph belongs, use *Restore this paragraph* to preview and restore it. A long search shows its progress, can be stopped, and offers to read further back, up to 1,000 versions.
- **Status bar** : how long ago the active note was last committed, with a dot when it has uncommitted edits.
- **Version links** : *Copy version link* in a version's menu; clicking the link later opens that version against the current note.

Lab tools (review inbox, work events, knowledge tracing, provenance lens, annotations, history health, knowledge-graph playback, historical sandboxes, history sources) sit behind *Show lab tools* in settings and are off by default. The full feature list, in Chinese, is in [docs/FEATURES_zh.md](docs/FEATURES_zh.md).

</details>

<details>
<summary><b>Safety, privacy and what the plugin touches</b></summary>

| What the plugin does | What it never does |
|---|---|
| Runs `git log`, `git show`, `git diff`, `git status` and similar read-only commands | Commit to your branches, push, pull, fetch, reset, revert, stage, initialise a repository, or switch the active vault’s branch |
| Writes to the working file only when you confirm a restore, after re-checking the file; *Save as copy* creates a new note beside it (for example `Weekend essay.git-faa849b.md`) and leaves the note as it is | Write anything to the repository on its own |
| Stores milestones, snapshots, undo history and settings in this vault's plugin data | Send anything over the network |

**Network:** no network requests from the plugin. History-reading Git calls run with `GIT_NO_LAZY_FETCH=1` and `GIT_OPTIONAL_LOCKS=0`, so reading history never fetches from a remote or rewrites the index.

**Files outside the vault:** the repository may start in a folder above your vault; the plugin reads it with `git`. The lab tool *historical sandboxes* writes copies of an old vault state to a per-user application data folder (the user’s Application Support folder on macOS, local application data on Windows, or local data directory on Linux), only when you create a sandbox. Creating or removing a sandbox also updates Git worktree metadata in the repository. It does not switch the active vault’s branch. The lab view *Version annotations* has *Sync to Git notes…*, which, only when you confirm it, writes the annotations to `refs/notes/git-note-history-review` in the repository (a commit on that notes ref, never on your branches). The plugin also watches the repository's `.git` and `.git/logs` folders (nothing is read until they change) so the status bar notices commits made outside the plugin.

#### What the plugin touches

The [community directory](https://community.obsidian.md/plugins/git-note-history) scorecard lists two warnings and two other items for this plugin. None of them touches the network.

| Scorecard item | Why it is needed | Where it is used |
|---|---|---|
| **Shell Execution** (`child_process`) | Git history lives in the repository, not in the vault, so the plugin starts the `git` program you set in the settings. It calls `git` directly with a list of arguments, never through a shell, so nothing in a note or file name can run as a command. | Reading history (`git log`, `show`, `diff`, `status`, `blame`), and the lab tool *historical sandboxes*, which also runs `git worktree` to check out an old state. |
| **Direct Filesystem Access** (`fs`) | The vault API cannot see folders above the vault, where the repository may start. | Resolving the repository folder and checking that a moved repository still exists; watching the repository's `.git` and `.git/logs` folders so the status bar notices commits made outside the plugin; and, only when you create a historical sandbox, writing and later removing its copy in the application data folder named above. |
| **Vault Enumeration** (`getMarkdownFiles`) | Restoring an old version can remove a heading or block that other notes link to. To warn you, the plugin looks through the link index Obsidian already keeps for every note. | The restore preview's link check, and the backlink counts in the *Link impact* view. Only links are read from Obsidian's cache, not note contents. |
| **Clipboard Access** | Copy buttons. The plugin only writes to the clipboard and never reads it. | Only when you click a copy button: a version link, a commit hash, a block or a whole version's text, a restore result, a file path, or a review pack. |

</details>

<a id="starting-with-git"></a>
<details>
<summary><b>No Git yet? Start one</b></summary>

Git Note History reads history that already exists. To start one:

1. Install Git from [git-scm.com](https://git-scm.com/downloads).
2. Either install the Obsidian Git community plugin and follow its setup, or open a terminal in your vault folder and run `git init`, then `git add -A` and `git commit -m "First snapshot"`.
3. Commit again whenever you want a version you can come back to. Obsidian Git can do this on a timer.

The plugin itself never runs any of these commands for you.

</details>

<details>
<summary><b>Language and themes</b></summary>

The whole interface, lab tools included, follows Obsidian's language: Chinese, or English for every other language.

Colours, radii and spacing come from your theme's variables, and styles only apply inside the plugin's own views, dialogs and settings. *Look* in settings switches between *Standard* and *Journal* (a paper-like panel with a serif title); month headings use serif numbers unless you turn them off. Checked in light and dark mode with Default, Minimal, Blue Topaz and AnuPpuccin, including a narrow sidebar, the side-by-side diff (line numbers, horizontal space, long paths) and dropdowns. *Reduce transparency* and *Reduce motion* are respected.

</details>

<details>
<summary><b>Limits</b></summary>

- Desktop only (it runs `git`).
- History reads are bounded (100 commits per note by default, configurable).
- Shallow or partial clones, LFS pointers and missing objects are reported as such; the plugin does not try to repair them.
- Renames are followed with `git log --follow`.

</details>

<details>
<summary><b>Development and verifying a release</b></summary>

```bash
npm ci
npm run check          # type-check, build, official lint, tests
npm run package:release
```

TypeScript + esbuild, tested with Vitest and linted with the official `eslint-plugin-obsidianmd` rules. See [CONTRIBUTING.md](.github/CONTRIBUTING.md) for checks and reporting issues, [RELEASING.md](docs/RELEASING.md) for the release checklist and [CHANGELOG.md](CHANGELOG.md) for versions.

From 0.12.1 on, the release files carry a GitHub build attestation; check one with `gh attestation verify main.js -R Rexxall/obsidian-git-history-view`.

</details>

MIT License
