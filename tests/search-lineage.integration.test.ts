import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { App, TFile } from "obsidian";
import type { DetailRequest, EffectiveVersionGroup, GitCommitVersion, GitFileHistory, GitNoteHistorySettings } from "../src/models";
import type { ContentLifecycle } from "../src/history/content-search";

vi.mock("obsidian", async () => ({
  ...(await vi.importActual<object>("./obsidian-runtime")),
  FuzzySuggestModal: class {}, ItemView: class {}, MarkdownRenderer: { render: vi.fn() }, Menu: class {}, Modal: class {},
  Notice: vi.fn(), SearchComponent: class {}, Setting: class {}, TFile: class {}, TFolder: class {}, WorkspaceLeaf: class {},
  getLanguage: () => "en", setIcon: vi.fn()
}));
import { FileSystemAdapter } from "obsidian";
import { GitClient } from "../src/git/git-client";
import { GitNoteHistoryView } from "../src/views/history-view";
import { groupEffectiveVersions } from "../src/history/version-groups";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

interface Internals {
  history: GitFileHistory;
  searchHistoricalContent: (query: string, generation: number) => Promise<void>;
  contentLifecycle: () => ContentLifecycle | null;
  openEffectiveGroupComparison: (group: EffectiveVersionGroup) => Promise<void>;
  trailText: (key: string) => string | undefined;
  openVersionPair: (baseKey: string, targetKey: string) => Promise<void>;
  selectedTimelineCommit: () => GitCommitVersion | undefined;
}

function notebook() {
  const root = mkdtempSync(path.join(tmpdir(), "gnh-lineage-"));
  roots.push(root);
  let minute = 0;
  const git = (...args: string[]): string => {
    const date = new Date(Date.UTC(2026, 11, 10, 1, minute)).toISOString();
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
    });
  };
  const write = (text: string): void => writeFileSync(path.join(root, "Note.md"), text);
  const commit = (text: string, subject: string, minutes = 60): void => { minute += minutes; write(text); git("add", "."); git("commit", "-qm", subject); };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Writer");
  git("config", "user.email", "writer@example.com");
  const search = async (query: string) => {
    const stat = { mtime: minute, ctime: 0, size: 1 };
    const note = { path: "Note.md", extension: "md", basename: "Note", stat } as unknown as TFile;
    class Adapter extends FileSystemAdapter { getBasePath(): string { return root; } }
    const read = (): string => readFileSync(path.join(root, "Note.md"), "utf8");
    const app = { vault: { adapter: new Adapter(), getFileByPath: () => note, read: async () => read() } } as unknown as App;
    const settings = { gitExecutable: "git", repositoryRoot: "", maxCommits: 100, defaultDetailMode: "side-by-side" } as GitNoteHistorySettings;
    const client = new GitClient(app, () => settings);
    const history = await client.loadFileHistory(note);
    const openDetail = vi.fn(async (_request: DetailRequest) => {});
    const view = Object.create(GitNoteHistoryView.prototype) as Internals;
    const contents = new Map<string, string>();
    for (const item of history.commits) contents.set(item.hash, await client.getFileContent(root, item.hash, item.historicalPath));
    const groups = groupEffectiveVersions(history.commits, {}, contents);
    Object.assign(view, {
      history, targetFile: note, currentContent: read(), query, contentSearchGeneration: 1, contentSearchLoading: true,
      commitContents: contents, baseContents: new Map(), unreadableVersions: new Set(), contentSearchMatches: new Map(),
      contentSearchReadable: new Set(), contentSearchBases: new Map(), contentSearchHead: null, contentSearchScanned: 0, contentSearchFailed: 0,
      effectiveGroups: groups, showRawCommits: false, showNamedMilestonesOnly: false, selectedIndex: 0,
      render: vi.fn(), plugin: { gitClient: client, settings, openDetail, getFileReviewState: () => ({}) }
    });
    await view.searchHistoricalContent(query, 1);
    const subject = (key: string | undefined): string | undefined => history.commits.find((item) => item.hash === key)?.subject ?? key;
    const trail = view.contentLifecycle()!;
    const sides = async (): Promise<string[]> => {
      const { base, target } = openDetail.mock.calls.at(-1)![0];
      return Promise.all([base, target].map(async (side) =>
        side.kind === "commit" ? client.getFileContent(root, side.commit.hash, side.commit.historicalPath) : read()));
    };
    return { view, groups, subject, trail, sides };
  };
  return { git, write, commit, search, wait: () => { minute += 60; } };
}

const L = "the lantern stayed lit\n\n";
const text = (top: string, line: string, end: string): string => `${top}\n\nmid\n\n${line}filler one\n\nfiller two\n\n${end}\n`;

describe("who deleted it, with two devices", () => {
  it("names the version that deleted the sentence, not one that never had it", async () => {
    const { git, commit, search, wait } = notebook();
    commit(text("top", "", "end"), "base");
    git("branch", "phone");
    commit(text("top", L, "end"), "laptop adds");
    git("switch", "-q", "phone");
    commit(text("top", "", "end 2"), "phone edits the ending");
    git("switch", "-q", "main");
    wait();
    git("merge", "-q", "--no-edit", "phone");
    let found = await search("lantern stayed");
    expect(found.trail).toMatchObject({ currentPresent: true, confirmedReappearances: 0 });
    expect(found.trail.removedByKey).toBeUndefined();
    commit(text("top", "", "end 2"), "laptop deletes");
    found = await search("lantern stayed");
    expect(found.subject(found.trail.removedByKey)).toBe("laptop deletes");
    expect(found.subject(found.trail.firstAppearanceKey)).toBe("laptop adds");
    expect(found.trail).toMatchObject({ currentPresent: false, confirmedReappearances: 0, lostInMerge: false });
    commit(text("top", L, "end 2"), "laptop adds again");
    found = await search("lantern stayed");
    expect(found.trail).toMatchObject({ currentPresent: true, confirmedReappearances: 1 });
  });

  it("names the phone's deletion although the laptop still had the sentence later", async () => {
    const { git, commit, search, wait } = notebook();
    commit(text("top", L, "end"), "base");
    git("branch", "phone");
    git("switch", "-q", "phone");
    commit(text("top", "", "end"), "phone deletes");
    git("switch", "-q", "main");
    commit(text("top", L, "end 2"), "laptop edits the ending");
    wait();
    git("merge", "-q", "--no-edit", "phone");
    const { trail, subject } = await search("lantern stayed");
    expect(subject(trail.removedByKey)).toBe("phone deletes");
    expect(subject(trail.lastPresenceKey)).toBe("base");
    expect(trail.lostInMerge).toBe(false);
  });

  it("puts back the wording the merge kept, not the other branch's", async () => {
    const { git, write, commit, search, wait } = notebook();
    commit("top\n\nend\n", "base");
    git("branch", "phone");
    commit("top\n\nthe lamp is lit, door shut\n\nend\n", "laptop");
    git("switch", "-q", "phone");
    commit("top\n\nthe lamp is lit, door open\n\nend\n", "phone");
    git("switch", "-q", "main");
    wait();
    try { git("merge", "-q", "phone"); } catch { /* the conflict */ }
    write("top\n\nthe lamp is lit, door shut\n\nend, merged\n");
    git("add", ".");
    git("commit", "-qm", "merge");
    const merge = git("rev-parse", "HEAD").trim();
    const last = async (): Promise<string | undefined> => {
      const { view, trail } = await search("lamp is lit");
      expect(trail.lastPresenceKey).toBe(merge);
      return view.trailText(merge);
    };
    write("top\n\nend, merged\n");
    expect(await last()).toContain("door shut");
    commit("top\n\nend, merged\n", "deletes");
    expect(await last()).toContain("door shut");
    const { view, trail, sides } = await search("lamp is lit");
    await view.openVersionPair(trail.lastPresenceKey!, "working");
    expect((await sides())[0]).toContain("door shut");
  });

  it("says a merge lost it, not the working copy", async () => {
    const { git, write, commit, search, wait } = notebook();
    commit(`one\n\n${L}`, "start");
    git("branch", "phone");
    git("switch", "-q", "phone");
    commit(`one phone\n\n${L}`, "phone");
    git("switch", "-q", "main");
    commit(`one laptop\n\n${L}`, "laptop");
    wait();
    try { git("merge", "-q", "phone"); } catch { /* the conflict */ }
    write("one both\n");
    git("add", ".");
    git("commit", "-qm", "merge");
    let { trail, subject } = await search("lantern stayed");
    expect(trail.removedByKey).toBeUndefined();
    expect(trail).toMatchObject({ lostInMerge: true, currentPresent: false, confirmedReappearances: 0 });
    // Edits that are not committed did not delete it either.
    write("one both, edited\n");
    ({ trail, subject } = await search("lantern stayed"));
    expect(trail).toMatchObject({ lostInMerge: true });
    expect(trail.removedByKey).toBeUndefined();
    commit("one both, edited\n", "after the merge");
    ({ trail, subject } = await search("lantern stayed"));
    expect(subject(trail.removedByKey)).toBeUndefined();
    expect(trail.lostInMerge).toBe(true);
  });

  it("still names the working copy, and a plain commit, in a straight history", async () => {
    const { write, commit, search } = notebook();
    commit("one\n", "start");
    commit(`one\n\n${L}`, "adds");
    write("one\n");
    let { trail, subject } = await search("lantern stayed");
    expect(trail.removedByKey).toBe("working");
    commit("one\n", "deletes");
    ({ trail, subject } = await search("lantern stayed"));
    expect(subject(trail.removedByKey)).toBe("deletes");
    expect(subject(trail.lastPresenceKey)).toBe("adds");
  });
});

describe("opening a search result", () => {
  it("shows the sentence on at least one side when it came and went inside a merged row", async () => {
    const { commit, search } = notebook();
    for (const words of ["a", "b", "c"]) commit(`${words}\n`, words);
    commit("start\n", "write");
    commit("start\n\nmore\n", "write", 120);
    commit(`start\n\nmore\n\n${L}`, "write", 5);
    commit(`start\n\nmore\n\n${L}tail\n`, "write", 5);
    commit("start\n\nmore\n\ntail\n", "write", 5);
    const { view, groups, sides, subject } = await search("lantern stayed");
    const group = groups.find((item) => item.commits.length === 4)!;
    expect(group, JSON.stringify(groups.map((item) => item.commits.length))).toBeDefined();
    await view.openEffectiveGroupComparison(group);
    expect((await sides()).some((side) => side.includes("lantern stayed"))).toBe(true);
    // The buttons under the list act on the same version.
    expect(view.selectedTimelineCommit()?.hash).toBe(group.commits[1]!.hash);
    expect(subject(group.commits[1]!.hash)).toBe("write");
  });

  it("opens the whole row when its newest version has the sentence, or nothing is searched", async () => {
    const { commit, search } = notebook();
    for (const words of ["a", "b", "c"]) commit(`${words}\n`, words);
    commit("start\n", "write");
    commit("start\n\nmore\n", "write", 120);
    commit(`start\n\nmore\n\n${L}`, "write", 5);
    commit(`start\n\nmore\n\n${L}tail\n`, "write", 5);
    const { view, groups, sides } = await search("lantern stayed");
    await view.openEffectiveGroupComparison(groups[0]!);
    expect(await sides()).toEqual(["start\n", `start\n\nmore\n\n${L}tail\n`]);
  });
});
