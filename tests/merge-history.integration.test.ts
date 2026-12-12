import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileSystemAdapter } from "obsidian";
import type { App, TFile } from "obsidian";
import { GitClient } from "../src/git/git-client";
import { parseGitLog } from "../src/git/parse-log";
import { excerptBase, excerptForVersions } from "../src/history/timeline-row";
import { groupEffectiveVersions } from "../src/history/version-groups";
import type { GitNoteHistorySettings } from "../src/models";

class TestAdapter extends FileSystemAdapter {
  constructor(private readonly root: string) {
    super();
  }
  getBasePath(): string {
    return this.root;
  }
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A repository with `Note.md`, a `git` helper that commits at a given minute, and a client that reads it. */
function repository(name = "Note.md"): {
  root: string;
  git: (args: string[], minute?: number) => string;
  write: (text: string, file?: string) => void;
  client: GitClient;
  note: TFile;
} {
  const root = mkdtempSync(path.join(tmpdir(), "gnh-merge-"));
  roots.push(root);
  const git = (args: string[], minute?: number): string => execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      ...(minute === undefined ? {} : {
        GIT_AUTHOR_DATE: `2026-12-10T10:${String(minute).padStart(2, "0")}:00+09:00`,
        GIT_COMMITTER_DATE: `2026-12-10T10:${String(minute).padStart(2, "0")}:00+09:00`
      })
    }
  });
  git(["init", "-q"]);
  git(["config", "user.name", "Writer"]);
  git(["config", "user.email", "writer@example.com"]);
  const write = (text: string, file = name): void => writeFileSync(path.join(root, file), text);
  const settings = { gitExecutable: "git", repositoryRoot: "", maxCommits: 100, showStatusBar: true } as GitNoteHistorySettings;
  const note = {
    path: name,
    extension: "md",
    basename: name.replace(/\.md$/, ""),
    get stat() {
      const stats = statSync(path.join(root, name));
      return { ctime: stats.ctimeMs, mtime: stats.mtimeMs, size: stats.size };
    }
  } as unknown as TFile;
  const app = {
    vault: {
      adapter: new TestAdapter(root),
      getFileByPath: () => note,
      read: async () => readFileSync(path.join(root, name), "utf8")
    }
  } as unknown as App;
  return { root, git, write, client: new GitClient(app, () => settings), note };
}

describe("merges in a note's history", () => {
  it("measures the edit after a merge from the merge, not from a commit that never touched the note", async () => {
    const { git, write, client, note } = repository();
    write("top\nmid\nbottom\n");
    git(["add", "Note.md"]);
    git(["commit", "-qm", "v0"], 0);
    const main = git(["branch", "--show-current"]).trim();
    git(["checkout", "-qb", "feature"]);
    write("top\nmid\n");
    git(["commit", "-qam", "vault backup: b2"], 2);
    git(["checkout", "-q", main]);
    write("top-from-main\nmid\nbottom\n");
    git(["commit", "-qam", "vault backup: b1"], 1);
    git(["merge", "-q", "--no-edit", "feature"], 3);
    const merge = git(["rev-parse", "HEAD"]).trim();
    write("x\n", "other.md");
    git(["add", "other.md"]);
    git(["commit", "-qm", "other"], 4);
    write("top-from-main\nmid\nafter\n");
    git(["commit", "-qam", "vault backup: after"], 5);

    const history = await client.loadFileHistory(note);
    const after = history.commits[0]!;
    expect(after.subject).toBe("vault backup: after");
    const base = excerptBase(history.commits, after, history.hasMoreHistory);
    expect(base).toMatchObject({ kind: "version" });
    if (base?.kind !== "version") return;
    // The detail opens the merge, the version the note had, with its own subject.
    const version = base.commit ?? await client.getCommitVersion(history.context.repositoryRoot, base.hash, base.path);
    expect(version?.hash).toBe(merge);
    expect(version?.subject).toMatch(/^Merge branch/);
    const read = (hash: string, file: string): string => git(["show", `${hash}:${file}`]);
    expect(excerptForVersions(history.commits, after, after, false, read)).toMatchObject({ kind: "added", text: "after" });
  });

  it("does not let a user's log.diffMerges setting add combined or repeated merge lines", async () => {
    const { git, write, client, note } = repository();
    git(["config", "log.diffMerges", "cc"]);
    write("a\nb\nc\n");
    git(["add", "Note.md"]);
    git(["commit", "-qm", "v0"], 0);
    const main = git(["branch", "--show-current"]).trim();
    git(["checkout", "-qb", "feature"]);
    write("a\nb\n");
    git(["commit", "-qam", "feature"], 2);
    git(["checkout", "-q", main]);
    write("A\nb\nc\n");
    git(["commit", "-qam", "main"], 1);
    git(["merge", "-q", "--no-edit", "feature"], 3);
    const history = await client.loadFileHistory(note);
    const hashes = history.commits.map((item) => item.hash);
    expect(new Set(hashes).size).toBe(hashes.length);
    for (const item of history.commits) {
      expect(item.changeType).toMatch(/^[AMRCD]$/);
      if (item.blobBefore !== undefined) expect(item.blobBefore).toMatch(/^[0-9a-f]{40}$/);
    }
  });

  it("does not take a combined merge line's mode for a blob", () => {
    const raw = [
      `\u001e${"b".repeat(40)}\u001fbbbbbbb\u001fW\u001fw@x\u001f2026-12-10T10:00:00+09:00\u001fMerge\u001f\u001f${"a".repeat(40)} ${"c".repeat(40)}\u001d`,
      "",
      `::100644 100644 100644 ${"1".repeat(40)} ${"2".repeat(40)} ${"3".repeat(40)} MM\tNote.md`
    ].join("\n");
    const [merge] = parseGitLog(raw, "Note.md");
    expect(merge?.blobBefore).toBeUndefined();
    expect(merge?.blobAfter).toBeUndefined();
    expect(merge?.changeType).toBe("M");
  });

  it("keeps a branch's edit apart from the other branch's revert to the same text", async () => {
    const { git, write, client, note } = repository();
    write("start\n");
    git(["add", "Note.md"]);
    git(["commit", "-qm", "vault backup: start"], 0);
    write("top\n1\n2\n3\n4\nmid\n");
    git(["commit", "-qam", "vault backup: v0"], 1);
    const v0 = git(["rev-parse", "HEAD"]).trim();
    const main = git(["branch", "--show-current"]).trim();
    write("top\n1\n2\n3\n4\nmid\ntemp\n");
    git(["commit", "-qam", "vault backup: m1"], 2);
    write("top\n1\n2\n3\n4\nmid\n");
    git(["commit", "-qam", "vault backup: m2"], 3);
    git(["checkout", "-qb", "feature", v0]);
    write("top\n1\n2\n3\n4\n");
    git(["commit", "-qam", "vault backup: f1"], 4);
    git(["checkout", "-q", main]);
    write("top-main\n1\n2\n3\n4\nmid\n");
    git(["commit", "-qam", "vault backup: m3"], 5);
    git(["merge", "-q", "--no-edit", "feature"], 6);

    const history = await client.loadFileHistory(note);
    const f1 = history.commits.find((item) => item.subject === "vault backup: f1")!;
    expect(excerptBase(history.commits, f1, history.hasMoreHistory)).toMatchObject({ kind: "version", hash: v0 });
    const groups = groupEffectiveVersions(history.commits, {});
    const holding = groups.find((group) => group.commits.includes(f1))!;
    expect(holding.commits.map((item) => item.subject)).toEqual(["vault backup: f1"]);
  });

  it("skips a parallel revert across an unrelated commit", async () => {
    const { git, write, client, note } = repository();
    const original = "top\n1\n2\n3\n4\nend\n";
    write("start\n");
    git(["add", "Note.md"]);
    git(["commit", "-qm", "start"], 0);
    write(original);
    git(["commit", "-qam", "v0"], 1);
    const v0 = git(["rev-parse", "HEAD"]).trim();
    const main = git(["branch", "--show-current"]).trim();
    write(original + "temporary\n");
    git(["commit", "-qam", "m1"], 2);
    write(original);
    git(["commit", "-qam", "m2"], 3);
    git(["checkout", "-qb", "feature", v0]);
    write("other\n", "other.md");
    git(["add", "other.md"]);
    git(["commit", "-qm", "other"], 4);
    write(original + "feature\n");
    git(["commit", "-qam", "f1"], 5);
    git(["checkout", "-q", main]);
    write(original.replace("top", "main"));
    git(["commit", "-qam", "m3"], 6);
    git(["merge", "-q", "--no-edit", "feature"], 7);

    const history = await client.loadFileHistory(note);
    const f1 = history.commits.find((item) => item.subject === "f1")!;
    const base = excerptBase(history.commits, f1, history.hasMoreHistory);
    expect(base?.kind).toBe("version");
    if (base?.kind !== "version") return;
    const version = base.commit ?? await client.getCommitVersion(history.context.repositoryRoot, base.hash, base.path);
    expect.soft(version?.subject).toBe("v0");
    const holding = groupEffectiveVersions(history.commits, {}).find((group) => group.commits.includes(f1))!;
    expect(holding.commits.map((item) => item.subject)).toEqual(["f1"]);

    // Even when v0 is outside the window, m2 is still the parent of m3 on the other branch.
    const limited = await client.loadFileHistory(note, 3);
    const child = limited.commits.find((item) => item.subject === "f1")!;
    const prior = excerptBase(limited.commits, child, limited.hasMoreHistory);
    expect(prior?.kind).toBe("version");
    if (prior?.kind !== "version") return;
    const resolved = prior.commit ?? await client.getCommitVersion(limited.context.repositoryRoot, prior.hash, prior.path);
    expect(resolved?.hash).toBe(v0);
  });

  it("runs rev-list and working tree stats in parallel", async () => {
    const { git, write, client, note } = repository();
    for (const text of ["one", "two", "one"]) {
      write(text);
      git(["add", "Note.md"]);
      git(["commit", "-qm", text]);
    }
    git(["commit", "--allow-empty", "-qm", "unrelated"]);
    write("after");
    git(["commit", "-qam", "after"]);

    const runner = client as unknown as { runGit(cwd: string, args: string[], input?: string): Promise<string> };
    const runGit = runner.runGit.bind(client);
    const pending = new Set<string>();
    let overlapped = false;
    vi.spyOn(runner, "runGit").mockImplementation(async (cwd, args, input) => {
      const command = args[0]!;
      if (command !== "rev-list" && !(command === "diff" && args.includes("--numstat"))) {
        return runGit(cwd, args, input);
      }
      pending.add(command);
      if (pending.size === 2) overlapped = true;
      try {
        return await runGit(cwd, args, input);
      } finally {
        pending.delete(command);
      }
    });
    const history = await client.loadFileHistory(note);
    expect(history.commits[0]!.noteParentHash).toBe(history.commits[1]!.hash);
    expect(history.workingTreeStats).toMatchObject({ addedLines: 0, deletedLines: 0 });
    expect(overlapped).toBe(true);
  });

  it("keeps a linear revert as the base across an unrelated commit", async () => {
    const { git, write, client, note } = repository();
    for (const [index, text] of ["start", "one", "two", "same", "temporary", "same"].entries()) {
      write(text);
      git(["add", "Note.md"]);
      git(["commit", "-qm", `vault backup: ${index}`], index);
    }
    const revert = git(["rev-parse", "HEAD"]).trim();
    write("other", "other.md");
    git(["add", "other.md"]);
    git(["commit", "-qm", "other"], 6);
    write("after");
    git(["commit", "-qam", "vault backup: after"], 7);
    const history = await client.loadFileHistory(note);
    expect(excerptBase(history.commits, history.commits[0]!, false)).toMatchObject({ hash: revert });
    expect(groupEffectiveVersions(history.commits, {})).toHaveLength(1);
  });

  it("still merges quick backups when other files were committed in between", async () => {
    const { git, write, client, note } = repository();
    for (let index = 0; index < 7; index += 1) {
      write(`line ${index}\n`.repeat(index + 1));
      git(["add", "Note.md"]);
      git(["commit", "-qm", `vault backup: ${index}`], index * 2);
      write(`${index}\n`, "other.md");
      git(["add", "other.md"]);
      git(["commit", "-qm", "vault backup: other"], index * 2 + 1);
    }
    const history = await client.loadFileHistory(note);
    expect(history.commits).toHaveLength(7);
    expect(groupEffectiveVersions(history.commits, {}).length).toBeLessThan(7);
  });
});

describe("paths Git quotes", () => {
  it("follows a rename to a name with a double quote", async () => {
    const name = 'Note "1".md';
    const { git, write, client, note } = repository(name);
    write("one\n", "Old.md");
    git(["add", "Old.md"]);
    git(["commit", "-qm", "Create"], 0);
    git(["mv", "Old.md", name]);
    git(["commit", "-qm", "vault backup: rename"], 1);
    write("one\ntwo\n");
    git(["commit", "-qam", "vault backup: edit"], 2);
    const history = await client.loadFileHistory(note);
    expect(history.commits.map((item) => item.historicalPath)).toEqual([name, name, "Old.md"]);
    expect(history.commits[1]).toMatchObject({ changeType: "R", previousPath: "Old.md" });
  });
});


describe("unquoteGitPath", () => {
  it("reads Git's C quotes and octal bytes", async () => {
    const { unquoteGitPath } = await import("../src/git/parse-log");
    expect(unquoteGitPath('"Note \\"1\\".md"')).toBe('Note "1".md');
    expect(unquoteGitPath('"a\\\\b.md"')).toBe("a\\b.md");
    expect(unquoteGitPath('"caf\\303\\251.md"')).toBe("café.md");
    expect(unquoteGitPath("plain.md")).toBe("plain.md");
  });
});
