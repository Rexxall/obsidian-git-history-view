import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EffectiveVersionGroup, GitCommitVersion, GitFileHistory } from "../src/models";

vi.mock("obsidian", () => ({
  App: class {},
  ItemView: class {},
  MarkdownRenderer: { render: vi.fn() },
  Menu: class {},
  Modal: class {},
  Notice: class {},
  SearchComponent: class {},
  Setting: class {},
  TFile: class {},
  TFolder: class {},
  WorkspaceLeaf: class {},
  getLanguage: () => "en",
  normalizePath: (value: string) => value,
  setIcon: vi.fn()
}));

import { GitNoteHistoryView } from "../src/views/history-view";
import { excerptBase } from "../src/history/timeline-row";

/** Just enough of Obsidian's element helpers to render a timeline row in Node. */
class FakeElement {
  children: FakeElement[] = [];
  attributes = new Map<string, string>();
  classes = new Set<string>();
  text = "";
  disabled = false;
  isConnected = true;
  parentElement: FakeElement | null = null;

  constructor(public tag: string, options: { cls?: string; text?: string; attr?: Record<string, string> } = {}) {
    for (const name of (options.cls ?? "").split(/\s+/).filter(Boolean)) this.classes.add(name);
    if (options.text !== undefined) this.text = options.text;
    for (const [key, value] of Object.entries(options.attr ?? {})) this.attributes.set(key, String(value));
  }

  createEl(tag: string, options?: { cls?: string; text?: string; attr?: Record<string, string> }): FakeElement {
    const child = new FakeElement(tag, options);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  createDiv(options?: { cls?: string; text?: string; attr?: Record<string, string> }): FakeElement { return this.createEl("div", options); }
  createSpan(options?: { cls?: string; text?: string; attr?: Record<string, string> }): FakeElement { return this.createEl("span", options); }
  listeners = new Map<string, Array<(event: unknown) => void>>();
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  click(): void {
    for (const listener of this.listeners.get("click") ?? []) listener({ stopPropagation: () => {}, metaKey: false, ctrlKey: false });
  }
  setAttribute(key: string, value: string): void { this.attributes.set(key, value); }
  removeAttribute(key: string): void { this.attributes.delete(key); }
  getAttribute(key: string): string | null { return this.attributes.get(key) ?? null; }
  setText(text: string): void { this.text = text; }
  toggleClass(name: string, on: boolean): void { if (on) this.classes.add(name); else this.classes.delete(name); }
  addClass(name: string): void { this.classes.add(name); }
  removeClass(name: string): void { this.classes.delete(name); }
  matches(): boolean { return false; }
  querySelector(): null { return null; }
  querySelectorAll(): FakeElement[] { return []; }
  get classList(): { add: (name: string) => void; remove: (name: string) => void; contains: (name: string) => boolean } {
    return { add: (name) => this.classes.add(name), remove: (name) => this.classes.delete(name), contains: (name) => this.classes.has(name) };
  }
  get textContent(): string { return this.text + this.children.map((child) => child.textContent).join(" "); }
  find(className: string): FakeElement[] {
    return [...(this.classes.has(className) ? [this as FakeElement] : []), ...this.children.flatMap((child) => child.find(className))];
  }
}

function commit(hash: string, subject: string, extra: Partial<GitCommitVersion> = {}): GitCommitVersion {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    authorName: "Writer",
    authorEmail: "writer@example.com",
    authoredAt: "2026-07-21T10:00:00+09:00",
    subject,
    historicalPath: "Note.md",
    changeType: "M",
    addedLines: 1,
    deletedLines: 0,
    trailers: {},
    ...extra
  };
}

function group(commits: GitCommitVersion[], summary: string): EffectiveVersionGroup {
  return {
    id: commits[0]!.hash,
    commits,
    representative: commits[0]!,
    oldest: commits.at(-1)!,
    addedLines: 1,
    deletedLines: 0,
    duplicateCount: 0,
    whitespaceOnlyCount: 0,
    summary,
    isMilestone: false
  };
}

interface ViewInternals {
  history: GitFileHistory | null;
  commitContents: Map<string, string>;
  changeExcerpts: Map<string, unknown>;
  renderEffectiveGroupRow: (container: FakeElement, group: EffectiveVersionGroup, index: number, groups: EffectiveVersionGroup[], state: object) => void;
  renderCommitRow: (container: FakeElement, commit: GitCommitVersion, index: number, state: object) => void;
  openEffectiveGroupComparison: (group: EffectiveVersionGroup, index?: number, groups?: EffectiveVersionGroup[]) => Promise<void>;
  setFile: (file: unknown) => Promise<void>;
  expandedGroups: Set<string>;
}

function makeView(commits: GitCommitVersion[], contents: Record<string, string>, hasMoreHistory = false): { view: ViewInternals; openDetail: ReturnType<typeof vi.fn> } {
  const openDetail = vi.fn(async () => {});
  const view = Object.create(GitNoteHistoryView.prototype) as ViewInternals;
  Object.assign(view, {
    history: { context: { repositoryRoot: "/repo" }, commits, hasMoreHistory } as unknown as GitFileHistory,
    targetFile: { path: "Note.md", extension: "md" },
    commitContents: new Map(Object.entries(contents)),
    changeExcerpts: new Map(),
    baseContents: new Map(),
    unreadableVersions: new Set<string>(),
    readingSelectedVersion: "",
    render: vi.fn(),
    currentContent: "",
    expandedGroups: new Set<string>(),
    contentSearchMatches: new Map(),
    pathTransitions: [],
    compareSelection: new Set<string>(),
    selectedIndex: 0,
    query: "",
    plugin: {
      settings: { showCommitStats: false, defaultDetailMode: "side-by-side" },
      getFileReviewState: () => ({}),
      openDetail
    }
  });
  return { view, openDetail };
}

function trigger(container: FakeElement): FakeElement {
  return container.find("git-note-history-row-trigger")[0]!;
}

describe("timeline rows in the history view", () => {
  beforeEach(() => vi.clearAllMocks());

  it("gives a backup row the change sentence as its accessible name", () => {
    const newer = commit("bbbbbbbb", "vault backup: 2026-07-21 10:00", { parentHashes: ["aaaaaaaa"] });
    const older = commit("aaaaaaaa", "vault backup: 2026-07-21 09:00", { parentHashes: [] , changeType: "A" });
    const { view } = makeView([newer, older], { bbbbbbbb: "a\nMeet Mika on Friday.\n", aaaaaaaa: "a\n" });
    const container = new FakeElement("div");
    view.renderEffectiveGroupRow(container, group([newer], newer.subject), 0, [group([newer], newer.subject)], {});
    expect(trigger(container).getAttribute("aria-label")).toContain("Meet Mika on Friday.");

    const raw = new FakeElement("div");
    view.renderCommitRow(raw, newer, 0, {});
    expect(trigger(raw).getAttribute("aria-label")).toContain("Meet Mika on Friday.");
  });

  it("measures a commit against its parent, not the other branch's entry next to it in the log", () => {
    const feature = commit("cccccccc", "vault backup", { parentHashes: ["aaaaaaaa"] });
    const other = commit("bbbbbbbb", "vault backup", { parentHashes: ["aaaaaaaa"] });
    const base = commit("aaaaaaaa", "Base", { parentHashes: [], changeType: "A" });
    const { view } = makeView([feature, other, base], {
      cccccccc: "<picture>\n\nintro\n\n## Agent\n",
      bbbbbbbb: "intro\n",
      aaaaaaaa: "<picture>\n\nintro\n"
    });
    const container = new FakeElement("div");
    view.renderCommitRow(container, feature, 0, {});
    expect(container.textContent).toContain("Agent");
    expect(container.textContent).not.toContain("<picture>");
  });

  it("opens a group's changes against the version before it, even when search hides that version", async () => {
    const ticketC = commit("cccccccc", "ticket C", { parentHashes: ["bbbbbbbb"] });
    const middle = commit("bbbbbbbb", "middle", { parentHashes: ["aaaaaaaa"] });
    const ticketA = commit("aaaaaaaa", "ticket A", { parentHashes: [], changeType: "A" });
    const { view, openDetail } = makeView([ticketC, middle, ticketA], { cccccccc: "a\n", bbbbbbbb: "a\n临时\n", aaaaaaaa: "a\n" });
    const visible = [group([ticketC], "ticket C"), group([ticketA], "ticket A")];
    await view.openEffectiveGroupComparison(visible[0]!, 0, visible);
    expect(openDetail).toHaveBeenCalledWith(expect.objectContaining({ base: { kind: "commit", commit: middle } }));
  });

  it("titles a raw rename like the default row and hides the backup tool's author", () => {
    const renamed = commit("bbbbbbbb", "vault backup: 2", { changeType: "R", historicalPath: "B.md", parentHashes: ["aaaaaaaa"] });
    const before = commit("aaaaaaaa", "Create", { historicalPath: "A.md", parentHashes: [], changeType: "A" });
    const { view } = makeView([renamed, before], { bbbbbbbb: "same\n", aaaaaaaa: "same\n" });
    const container = new FakeElement("div");
    view.renderCommitRow(container, renamed, 0, {});
    const text = container.textContent;
    expect(text).toContain("Renamed note");
    expect(text).not.toContain("Blank lines or formatting only");
    expect(text).not.toContain("Writer");
  });

  it("shows each member of an expanded group with what it changed", () => {
    const newer = commit("cccccccc", "vault backup: 3", { parentHashes: ["bbbbbbbb"], authoredAt: "2020-01-02T10:05:00+09:00" });
    const middle = commit("bbbbbbbb", "vault backup: 2", { parentHashes: ["aaaaaaaa"], authoredAt: "2020-01-02T10:00:00+09:00" });
    const base = commit("aaaaaaaa", "Create", { parentHashes: [], changeType: "A", authoredAt: "2020-01-01T10:00:00+09:00" });
    const { view } = makeView([newer, middle, base], { cccccccc: "a\nb\nc\n", bbbbbbbb: "a\nb\n", aaaaaaaa: "a\n" });
    const merged = group([newer, middle], "2 consecutive edits merged");
    view.expandedGroups.add(merged.id);
    const container = new FakeElement("div");
    view.renderEffectiveGroupRow(container, merged, 0, [merged], {});
    const members = container.find("git-note-history-effective-member");
    expect(members).toHaveLength(2);
    expect(members[0]!.textContent).toContain("c");
    expect(members[1]!.textContent).toContain("b");
    expect(members[0]!.textContent).not.toContain("vault backup");
  });

  it("forgets the previous note's excerpts when the view follows another note", async () => {
    const { view } = makeView([], {});
    view.changeExcerpts.set("Old.md\nbbbbbbbb:aaaaaaaa", { kind: "added", text: "x" });
    Object.assign(view, {
      stopTimeMachinePlayback: vi.fn(),
      cancelContentSearch: vi.fn(),
      refresh: vi.fn(async () => {})
    });
    await view.setFile({ path: "Other.md", extension: "md" });
    expect(view.changeExcerpts.size).toBe(0);
  });

  it("reads the version just past the read limit so the last row still says what it changed", async () => {
    const last = commit("bbbbbbbb", "vault backup", { parentHashes: ["aaaaaaaa"] });
    const { view } = makeView([last], {}, true);
    const getFileContent = vi.fn(async (_root: string, hash: string) => (hash === "bbbbbbbb" ? "a\nNew line.\n" : "a\n"));
    Object.assign(view, {
      refreshGeneration: 1,
      timeMachinePosition: -1,
      effectiveGroups: [],
      showRawCommits: false,
      showNamedMilestonesOnly: false,
      render: vi.fn(),
      plugin: { ...(view as unknown as { plugin: object }).plugin, gitClient: { getFileContent } }
    });
    await (view as unknown as { refineEffectiveGroups: (generation: number) => Promise<void> }).refineEffectiveGroups(1);
    expect(getFileContent).toHaveBeenCalledWith("/repo", "aaaaaaaa", "Note.md");
    const container = new FakeElement("div");
    view.renderCommitRow(container, last, 0, {});
    expect(container.textContent).toContain("New line.");
  });

  it("reads an unread selected version before offering to restore it", async () => {
    const old = commit("aaaaaaaa", "Old version");
    const { view } = makeView([old], {});
    const restore = new FakeElement("button");
    let resolve!: (value: string) => void;
    const getFileContent = vi.fn(() => new Promise<string>((done) => { resolve = done; }));
    Object.assign(view, {
      currentContent: "same text\n",
      restoreButton: restore,
      readingSelectedVersion: "",
      selectedTimelineCommit: () => old,
      render: () => (view as unknown as { syncActionBar: () => void }).syncActionBar(),
      plugin: { ...(view as unknown as { plugin: object }).plugin, gitClient: { getFileContent } }
    });
    (view as unknown as { syncActionBar: () => void }).syncActionBar();
    expect(getFileContent).toHaveBeenCalledTimes(1);
    // While the text is being read the button cannot be pressed.
    expect(restore.disabled).toBe(true);
    resolve("same text\n");
    await new Promise((done) => setTimeout(done, 0));
    expect(restore.disabled).toBe(true);
    expect(restore.text).toBe("Same as now");
  });

});

const blob = (n: number): string => n.toString(16).padStart(40, "0");
const ZERO = "0".repeat(40);

describe("timeline rows, second review", () => {
  it("opens a parent the log does not list with its own time and subject", async () => {
    const child = commit("cccccccc", "Add an agent skill", { parentHashes: ["dddddddd"], blobBefore: blob(9), blobAfter: blob(2), authoredAt: "2026-12-10T21:01:00+09:00" });
    const { view, openDetail } = makeView([child], { cccccccc: "x\n" }, true);
    const parent = commit("dddddddd", "Merge branch", { authoredAt: "2026-12-10T18:55:00+09:00" });
    const getCommitVersion = vi.fn(async () => parent);
    Object.assign(view, { plugin: { ...(view as unknown as { plugin: object }).plugin, gitClient: { getCommitVersion } } });
    await view.openEffectiveGroupComparison(group([child], "vault backup"));
    expect(getCommitVersion).toHaveBeenCalledWith("/repo", "dddddddd", "Note.md");
    expect(openDetail).toHaveBeenCalledWith(expect.objectContaining({ base: { kind: "commit", commit: parent } }));
  });

  it("opens the change a member shows when it is clicked", async () => {
    const newer = commit("cccccccc", "vault backup: 3", { blobBefore: blob(2), blobAfter: blob(3) });
    const middle = commit("bbbbbbbb", "vault backup: 2", { blobBefore: blob(1), blobAfter: blob(2) });
    const base = commit("aaaaaaaa", "Create", { changeType: "A", blobBefore: ZERO, blobAfter: blob(1) });
    const { view, openDetail } = makeView([newer, middle, base], { cccccccc: "a\nb\nc\n", bbbbbbbb: "a\nb\n", aaaaaaaa: "a\n" });
    const merged = group([newer, middle], "2 consecutive edits merged");
    view.expandedGroups.add(merged.id);
    const container = new FakeElement("div");
    view.renderEffectiveGroupRow(container, merged, 0, [merged], {});
    container.find("git-note-history-effective-member")[0]!.click();
    await new Promise((done) => setTimeout(done, 0));
    expect(openDetail).toHaveBeenCalledWith(expect.objectContaining({
      base: { kind: "commit", commit: middle },
      target: { kind: "commit", commit: newer }
    }));
  });

  it("shows what a hand-written member changed, not only its title", () => {
    const newer = commit("cccccccc", "Fix wording", { blobBefore: blob(2), blobAfter: blob(3), authoredAt: "2026-07-21T10:05:00+09:00" });
    const middle = commit("bbbbbbbb", "Tidy", { blobBefore: blob(1), blobAfter: blob(2) });
    const base = commit("aaaaaaaa", "Create", { changeType: "A", blobBefore: ZERO, blobAfter: blob(1) });
    const { view } = makeView([newer, middle, base], { cccccccc: "a\nb\nThe new sentence.\n", bbbbbbbb: "a\nb\n", aaaaaaaa: "a\n" });
    const merged = group([newer, middle], "2 consecutive edits merged");
    view.expandedGroups.add(merged.id);
    const container = new FakeElement("div");
    view.renderEffectiveGroupRow(container, merged, 0, [merged], {});
    const member = container.find("git-note-history-effective-member")[0]!;
    expect(member.textContent).toContain("Fix wording");
    expect(member.textContent).toContain("The new sentence.");
  });

  it("leaves out the author of a backup tool's rename in the raw list", () => {
    const renamed = commit("bbbbbbbb", "vault backup: 2", { changeType: "R", historicalPath: "B.md", previousPath: "A.md", blobBefore: blob(1), blobAfter: blob(1) });
    const before = commit("aaaaaaaa", "Create", { historicalPath: "A.md", changeType: "A", blobBefore: ZERO, blobAfter: blob(1) });
    const { view } = makeView([renamed, before], { bbbbbbbb: "same\n", aaaaaaaa: "same\n" });
    const container = new FakeElement("div");
    view.renderCommitRow(container, renamed, 0, {});
    expect(container.textContent).toContain("Renamed note");
    expect(container.textContent).not.toContain("Writer");
  });

  it("names a merged row's size and search match, and a member's match, for screen readers", () => {
    const newer = commit("cccccccc", "vault backup: 3", { blobBefore: blob(2), blobAfter: blob(3) });
    const middle = commit("bbbbbbbb", "vault backup: 2", { blobBefore: blob(1), blobAfter: blob(2) });
    const base = commit("aaaaaaaa", "Create", { changeType: "A", blobBefore: ZERO, blobAfter: blob(1) });
    const { view } = makeView([newer, middle, base], { cccccccc: "a\nb\nc\n", bbbbbbbb: "a\nb\n", aaaaaaaa: "a\n" });
    Object.assign(view, { contentSearchMatches: new Map([["bbbbbbbb", { scope: "body", snippet: "b" }]]) });
    const merged = group([newer, middle], "2 consecutive edits merged");
    view.expandedGroups.add(merged.id);
    const container = new FakeElement("div");
    view.renderEffectiveGroupRow(container, merged, 0, [merged], {});
    const label = trigger(container).getAttribute("aria-label")!;
    expect(label).toContain("2 edits");
    expect(label).toContain("Text match");
    expect(container.find("git-note-history-effective-member")[1]!.getAttribute("aria-label")).toContain("Text match");
  });

  it("reads no extra versions on a cold open of a straight history", async () => {
    const commits = Array.from({ length: 30 }, (_, index) => commit(`c${String(index).padStart(7, "0")}`, "vault backup", {
      // Other files were committed in between, so no parent is in the note's own log.
      parentHashes: [`f${String(index).padStart(7, "0")}`],
      blobBefore: index === 29 ? ZERO : blob(30 - index - 1),
      blobAfter: blob(30 - index),
      changeType: index === 29 ? "A" : "M"
    }));
    const { view } = makeView(commits, {});
    const getFileContent = vi.fn(async (_root: string, hash: string) => `text of ${hash}\n`);
    Object.assign(view, {
      refreshGeneration: 1, timeMachinePosition: -1, effectiveGroups: [], showRawCommits: false, showNamedMilestonesOnly: false,
      plugin: { ...(view as unknown as { plugin: object }).plugin, gitClient: { getFileContent } }
    });
    await (view as unknown as { refineEffectiveGroups: (generation: number) => Promise<void> }).refineEffectiveGroups(1);
    expect(getFileContent).toHaveBeenCalledTimes(30);
  });

  it("reads the version the 160th row is measured from when it lies past the 160 read for grouping", async () => {
    const commits = Array.from({ length: 170 }, (_, index) => commit(`c${String(index).padStart(7, "0")}`, "vault backup", {
      blobBefore: blob(1000 - index - 1),
      blobAfter: blob(1000 - index)
    }));
    const { view } = makeView(commits, {}, true);
    const getFileContent = vi.fn(async (_root: string, hash: string) => `text of ${hash}\n`);
    Object.assign(view, {
      refreshGeneration: 1, timeMachinePosition: -1, effectiveGroups: [], showRawCommits: false, showNamedMilestonesOnly: false,
      plugin: { ...(view as unknown as { plugin: object }).plugin, gitClient: { getFileContent } }
    });
    await (view as unknown as { refineEffectiveGroups: (generation: number) => Promise<void> }).refineEffectiveGroups(1);
    expect(getFileContent).toHaveBeenCalledWith("/repo", "c0000160", "Note.md");
    expect(getFileContent).toHaveBeenCalledTimes(161);
  });

  it("asks the parent for a rename's old path at the end of the read window", async () => {
    const renamed = commit("bbbbbbbb", "vault backup", { changeType: "R", historicalPath: "B.md", previousPath: "A.md", parentHashes: ["aaaaaaaa"], blobBefore: blob(1), blobAfter: blob(2) });
    const { view } = makeView([renamed], {}, true);
    const getFileContent = vi.fn(async () => "x\n");
    Object.assign(view, {
      refreshGeneration: 1, timeMachinePosition: -1, effectiveGroups: [], showRawCommits: false, showNamedMilestonesOnly: false,
      plugin: { ...(view as unknown as { plugin: object }).plugin, gitClient: { getFileContent } }
    });
    await (view as unknown as { refineEffectiveGroups: (generation: number) => Promise<void> }).refineEffectiveGroups(1);
    expect(getFileContent).toHaveBeenCalledWith("/repo", "aaaaaaaa", "A.md");
  });
});

describe("timeline rows, third review", () => {
  it("opens a raw commit's own change when its row is clicked", async () => {
    const newer = commit("bbbbbbbb", "vault backup", { parentHashes: ["aaaaaaaa"], blobBefore: blob(1), blobAfter: blob(2) });
    const older = commit("aaaaaaaa", "Create", { changeType: "A", blobBefore: ZERO, blobAfter: blob(1) });
    const { view, openDetail } = makeView([newer, older], { bbbbbbbb: "a\nNew.\n", aaaaaaaa: "a\n" });
    Object.assign(view, { selectRow: vi.fn() });
    const container = new FakeElement("div");
    view.renderCommitRow(container, newer, 0, {});
    trigger(container).click();
    await new Promise((done) => setTimeout(done, 0));
    expect(openDetail).toHaveBeenCalledWith(expect.objectContaining({
      base: { kind: "commit", commit: older },
      target: { kind: "commit", commit: newer }
    }));
  });

  it("names a raw row's states for screen readers", () => {
    const newer = commit("bbbbbbbb", "vault backup", { parentHashes: ["aaaaaaaa"], blobBefore: blob(1), blobAfter: blob(2) });
    const older = commit("aaaaaaaa", "Create", { changeType: "A", blobBefore: ZERO, blobAfter: blob(1) });
    const { view } = makeView([newer, older], { bbbbbbbb: "a\nNew.\n", aaaaaaaa: "a\n" });
    Object.assign(view, { currentContent: "a\nNew.\n", contentSearchMatches: new Map([["bbbbbbbb", { scope: "properties", snippet: "x" }]]) });
    const container = new FakeElement("div");
    view.renderCommitRow(container, newer, 0, { baselineHash: "bbbbbbbb" });
    const label = trigger(container).getAttribute("aria-label")!;
    expect(label).toContain("Same as now");
    expect(label).toContain("Property match");
    expect(label).toContain("Compare baseline");
  });

  it("reads a property match as one, and an unread member as no duplicate", () => {
    const newer = commit("cccccccc", "vault backup: 3", { blobBefore: blob(2), blobAfter: blob(3) });
    const middle = commit("bbbbbbbb", "vault backup: 2", { blobBefore: blob(1), blobAfter: blob(2) });
    const { view } = makeView([newer, middle], {});
    Object.assign(view, { contentSearchMatches: new Map([["cccccccc", { scope: "properties", snippet: "x" }]]) });
    const merged = group([newer, middle], "2 consecutive edits merged");
    view.expandedGroups.add(merged.id);
    const container = new FakeElement("div");
    view.renderEffectiveGroupRow(container, merged, 0, [merged], {});
    const label = trigger(container).getAttribute("aria-label")!;
    expect(label).toContain("Property match");
    expect(label).not.toContain("Text match");
    expect(container.find("git-note-history-duplicate-badge")).toHaveLength(0);
    const expand = container.find("clickable-icon").find((element) => element.getAttribute("aria-label") === "Hide raw commits")!;
    expect(expand.getAttribute("aria-expanded")).toBe("true");
  });

  it("does not read the first version twice on a cold open", () => {
    const first = commit("aaaaaaaa", "Create");
    const { view } = makeView([first], {});
    const getFileContent = vi.fn(() => new Promise<string>(() => {}));
    Object.assign(view, {
      refiningGroups: true,
      restoreButton: new FakeElement("button"),
      selectedTimelineCommit: () => first,
      plugin: { ...(view as unknown as { plugin: object }).plugin, gitClient: { getFileContent } }
    });
    (view as unknown as { syncActionBar: () => void }).syncActionBar();
    expect(getFileContent).not.toHaveBeenCalled();
  });

  it("reads what the oldest member of the last read group is measured from", async () => {
    // Versions 160 and 161 are one group (quick backups); its base, version 162, lies past the 160 read.
    const commits = Array.from({ length: 170 }, (_, index) => commit(`c${String(index).padStart(7, "0")}`, "vault backup", {
      blobBefore: blob(1000 - index - 1),
      blobAfter: blob(1000 - index),
      authoredAt: new Date(Date.UTC(2026, 0, 1, 0, 0) - index * (index >= 159 && index <= 160 ? 60_000 : 86_400_000)).toISOString()
    }));
    const { view } = makeView(commits, {}, true);
    const getFileContent = vi.fn(async (_root: string, hash: string) => `text of ${hash}\n`);
    Object.assign(view, {
      refreshGeneration: 1, timeMachinePosition: -1, effectiveGroups: [], showRawCommits: false, showNamedMilestonesOnly: false,
      plugin: { ...(view as unknown as { plugin: object; }).plugin, gitClient: { getFileContent } }
    });
    await (view as unknown as { refineEffectiveGroups: (generation: number) => Promise<void> }).refineEffectiveGroups(1);
    const groups = (view as unknown as { effectiveGroups: EffectiveVersionGroup[] }).effectiveGroups;
    const last = groups.find((item) => item.commits.some((member) => member.hash === "c0000159"))!;
    expect(last.commits.length).toBeGreaterThan(1);
    const base = excerptBase(commits, last.oldest, true);
    expect(base?.kind === "version" && base.commit && getFileContent.mock.calls.some(([, hash]) => hash === base.commit!.hash)).toBe(true);
  });
});

