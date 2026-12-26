import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileSystemAdapter } from "obsidian";
import type { App, TFile } from "obsidian";
import { GitClient } from "../src/git/git-client";
import type { GitNoteHistorySettings } from "../src/models";

let root = "";
let client: GitClient;
const git = (...args: string[]): string => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const write = (name: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), text);
};
const save = (subject: string): void => { git("add", "-A"); git("commit", "-qm", subject); };
const note = (name: string): TFile => ({ path: name, stat: statSync(path.join(root, name)) }) as unknown as TFile;

beforeEach(() => {
  // Only this throwaway repository: no user or system Git settings, and no repository above it.
  root = mkdtempSync(path.join(tmpdir(), "gnh-paths-"));
  vi.stubEnv("GIT_CEILING_DIRECTORIES", path.dirname(root));
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Writer");
  git("config", "user.email", "writer@example.com");
  class Adapter extends FileSystemAdapter { getBasePath(): string { return root; } }
  const app = {
    vault: {
      adapter: new Adapter(),
      getFileByPath: (name: string) => existsSync(path.join(root, name)) ? note(name) : null,
      read: async (file: TFile) => readFileSync(path.join(root, file.path), "utf8")
    }
  } as unknown as App;
  client = new GitClient(app, () => ({ gitExecutable: "git", repositoryRoot: "", maxCommits: 100, reviewExcludedPaths: [] }) as unknown as GitNoteHistorySettings);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

describe("note names that Git could read as a pattern", () => {
  it("lists only the note's own versions when its name has square brackets", async () => {
    write("Plan [2].md", "mine\n"); save("mine");
    write("Plan 2.md", "other\n"); save("other");
    write("Plan 2.md", "other, edited\n");
    const history = await client.loadFileHistory(note("Plan [2].md"));
    expect(history.commits.map((commit) => commit.subject)).toEqual(["mine"]);
    expect(history.status.unstaged).toBe(false);
    expect(history.workingTreeStats).toMatchObject({ addedLines: 0, deletedLines: 0 });
  });

  it("does not call an uncommitted note committed because a similar name is", async () => {
    write("Plan 2.md", "other\n"); save("other");
    write("Plan [2].md", "never committed\n");
    const status = await client.loadNoteStatus(note("Plan [2].md"));
    expect(status.lastCommit).toBeNull();
    expect(status.status.untracked).toBe(true);
  });

  it("still follows a rename, and still names the rule that ignores a note", async () => {
    write("- 周报 “甲” [1].md", "one\ntwo\nthree\nfour\n"); save("first");
    renameSync(path.join(root, "- 周报 “甲” [1].md"), path.join(root, "it's [new].md")); save("renamed");
    const history = await client.loadFileHistory(note("it's [new].md"));
    expect(history.commits.map((commit) => [commit.subject, commit.historicalPath])).toEqual([
      ["renamed", "it's [new].md"], ["first", "- 周报 “甲” [1].md"]
    ]);
    write(".gitignore", "Private*\n");
    write("Private [1].md", "x\n");
    expect((await client.loadFileHistory(note("Private [1].md"))).emptyReason).toBe("ignored");
  });

  it("still finds every changed note for the review inbox", async () => {
    write("Folder/One.md", "one\n"); save("base");
    const base = git("rev-parse", "HEAD").trim();
    write("Folder/One.md", "one, edited\n"); save("edit");
    const inbox = await client.loadReviewInbox(base, []);
    expect(inbox.items.map((item) => item.path)).toEqual(["Folder/One.md"]);
  });
});

describe("restoring a deleted note", () => {
  const mergeByHand = (): void => {
    write("Note.md", "start\n"); save("start");
    git("switch", "-qc", "phone");
    write("Note.md", "from the phone\n"); save("phone");
    git("switch", "-q", "main");
    write("Note.md", "from the laptop\n"); save("laptop");
    try { git("merge", "-q", "phone"); } catch { /* the conflict */ }
    write("Note.md", "from the laptop\nfrom the phone\n"); save("both kept");
  };

  it("gives back the text the merge settled on, not one side of it", async () => {
    mergeByHand();
    rmSync(path.join(root, "Note.md"));
    expect((await client.getLatestExistingContent(root, "Note.md")).content).toBe("from the laptop\nfrom the phone\n");
    save("deleted");
    expect((await client.getLatestExistingContent(root, "Note.md")).content).toBe("from the laptop\nfrom the phone\n");
  });

  it("finds a deleted note whose name has square brackets", async () => {
    write("Plan [2].md", "mine\n"); save("mine");
    rmSync(path.join(root, "Plan [2].md")); save("deleted");
    write("Plan 2.md", "other\n"); save("other");
    expect((await client.getLatestExistingContent(root, "Plan [2].md")).content).toBe("mine\n");
  });

  it("says so when Git never had the note", async () => {
    write("Other.md", "x\n"); save("other");
    await expect(client.getLatestExistingContent(root, "Never.md")).rejects.toThrow();
  });
});

describe("reading the versions of a conflict", () => {
  const conflict = (): void => {
    write("Note.md", "start\n"); save("start");
    git("switch", "-qc", "phone");
    write("Note.md", "from the phone\n"); save("phone");
    git("switch", "-q", "main");
    write("Note.md", "from the laptop\n"); save("laptop");
    try { git("merge", "-q", "phone"); } catch { /* the conflict */ }
  };

  it("stops when a version is there but cannot be read, instead of offering an empty note", async () => {
    conflict();
    const blob = git("rev-parse", ":3:Note.md").trim();
    rmSync(path.join(root, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    await expect(client.getConflictVersions(note("Note.md"))).rejects.toThrow();
  });

  it("still opens a conflict where one side deleted the note", async () => {
    write("Note.md", "start\n"); save("start");
    git("switch", "-qc", "phone");
    rmSync(path.join(root, "Note.md")); save("deleted");
    git("switch", "-q", "main");
    write("Note.md", "from the laptop\n"); save("laptop");
    try { git("merge", "-q", "phone"); } catch { /* the conflict */ }
    expect(await client.getConflictVersions(note("Note.md"))).toMatchObject({ ancestor: "start\n", ours: "from the laptop\n", theirs: "" });
  });
});
