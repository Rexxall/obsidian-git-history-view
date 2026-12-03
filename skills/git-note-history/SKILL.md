---
name: git-note-history
description: Browse and compare Git versions of Obsidian notes. Use when asked to identify when a paragraph changed, cite a saved version, inspect uncommitted work or recover text from an earlier commit.
---

# Git Note History

Git Note History compares the vault’s Markdown working copy with its Git history. Start with a comparison when the user wants to see or recover an earlier passage.

## Before you start

Use a running Obsidian desktop app with the 1.12.7+ installer. This plugin requires Obsidian 1.13.0 or later. Enable **Settings → General → Command line interface** and install and enable Git Note History in the target vault.

Run `obsidian commands filter=git-note-history` first. Look for the full command ID in the output. A CLI error can still return exit code 0. With multiple vaults, put `vault="Workshop"` immediately after `obsidian` in each call, substituting the intended vault.

Open the note with `obsidian open path="Examples/Design.md"`. For real history, the file needs a Git repository and relevant commits, with Git available to the desktop app. `open-example` is self-contained. Rows marked **Lab** require the plugin’s lab tools setting (`showLabTools`).

## Commands

| CLI command                                                                           | Open first                                            | What happens                                                                    |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------- |
| `obsidian command id=git-note-history:compare-current-note-with-last-commit`          | Target Markdown note                                  | Opens a comparison of the working copy and its last commit.                     |
| `obsidian command id=git-note-history:open-example`                                   | Any view                                              | Opens the offline example dialog.                                               |
| `obsidian command id=git-note-history:open-current-note-git-history`                  | Target Markdown note                                  | Opens the note’s history panel.                                                 |
| `obsidian command id=git-note-history:open-git-workspace-review`                      | Any view                                              | Lab. Opens the workspace review inbox.                                          |
| `obsidian command id=git-note-history:open-current-working-event`                     | Any view, optionally a Markdown note                  | Lab. Opens uncommitted work, anchored to the active note if present.            |
| `obsidian command id=git-note-history:open-current-note-git-history-main`             | Target Markdown note                                  | Opens its full timeline in the main area.                                       |
| `obsidian command id=git-note-history:show-selected-paragraph-history`                | Markdown editor with selection or cursor in paragraph | Opens a dialog showing history for those lines.                                 |
| `obsidian command id=git-note-history:trace-current-note-knowledge-boundary`          | Markdown editor, optionally with selection            | Lab. Opens trace setup with the selected text.                                  |
| `obsidian command id=git-note-history:show-current-note-content-age`                  | Target Markdown note                                  | Lab. Opens the block-age dialog.                                                |
| `obsidian command id=git-note-history:resolve-current-note-git-conflict`              | Conflicted Markdown note                              | Opens the conflict resolver for reviewing and applying a resolution.            |
| `obsidian command id=git-note-history:refresh-current-note-git-history`               | Open history views                                    | Refreshes open views directly.                                                  |
| `obsidian command id=git-note-history:undo-last-git-restore`                          | Any view with a saved undo step                       | Immediately attempts to undo the last restore and opens the affected file.      |
| `obsidian command id=git-note-history:show-git-restore-history`                       | Any view                                              | Opens the restore history and undo stack dialog.                                |
| `obsidian command id=git-note-history:open-current-note-recovery-basket`              | Target Markdown note                                  | Opens its recovery basket.                                                      |
| `obsidian command id=git-note-history:open-historical-sandbox-manager`                | Any view                                              | Lab. Opens the historical sandbox manager.                                      |
| `obsidian command id=git-note-history:open-current-note-history-sources`              | Target Markdown note                                  | Lab. Opens the history sources view.                                            |
| `obsidian command id=git-note-history:open-current-note-knowledge-graph-time-machine` | Target Markdown note                                  | Lab. Opens graph playback for that note.                                        |
| `obsidian command id=git-note-history:open-current-note-provenance-lens`              | Target Markdown note                                  | Lab. Opens the provenance view.                                                 |
| `obsidian command id=git-note-history:open-current-note-review-annotations`           | Target Markdown note                                  | Lab. Opens version annotations.                                                 |
| `obsidian command id=git-note-history:annotate-current-note-version`                  | Target Markdown note                                  | Lab. Opens a dialog to annotate the working version.                            |
| `obsidian command id=git-note-history:annotate-selected-markdown-block`               | Markdown editor with selection or cursor              | Lab. Opens a dialog to annotate the selected lines or current block.            |
| `obsidian command id=git-note-history:open-current-note-history-health`               | Target Markdown note                                  | Lab. Opens its history health view.                                             |
| `obsidian command id=git-note-history:mark-current-note-git-history-reviewed`         | Target Markdown note with a commit                    | Lab. Directly records a review point for the latest commit and working content. |

## Links

A version link opens the saved revision against the current working copy. Example shape: `obsidian://git-note-history?vault=Workshop&file=Examples%2FDesign.md&commit=abc1234`. Use an existing vault-relative `file` and an actual 7–64 character hex `commit` or prefix from that file’s history. `vault` routes the link to Obsidian. Encode each value separately. The handler looks within the most recent 1,000 commits returned for the note.

## Files and formats

Use the existing tracked Markdown as input. For example, a note `Examples/Design.md` containing `## Fold test` followed by `The wider fold held.` can be compared at the file, paragraph or selected-line level. Normal YAML properties and fenced code are part of the versioned content; the note needs no plugin-specific field. Creating a note or adding a property cannot manufacture an earlier Git version.

A version link can be written directly into a citation note after approval. Restores change the current Markdown, and the plugin stores its own undo snapshots, receipts, annotations and review state. Leave those records to the plugin.

A historical sandbox can export a Git `.patch` and companion `.json` manifest. For example, a patch might contain `-Narrow fold` and `+Wide fold`; the manifest includes `schemaVersion: 1`, the `sandbox` record, `exportedAt`, `changedPaths` and `untrackedPaths`. An untracked file is listed by path only. Keep its contents separately if the user needs them before removing a sandbox.

## Safety

Confirm the file, revision, selected text and diff before restoring or applying a conflict resolution. Undo targets the latest eligible restore across the plugin. Check the stack first. It retains at most 12 steps, and undo stops if the note has since changed. Keep the user’s notes, plugin `data.json`, private history and credentials intact. Creating or removing a sandbox or exporting private history requires the user’s approval.

## Check it worked

In the timeline or comparison, match the file path, revision and changed lines to the request. Citation links should open that same comparison. After an approved restore, read the working note and check the affected passage and its surrounding text, then open the restore history to check the receipt.
