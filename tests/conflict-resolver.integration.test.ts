import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildResolvedConflict, parseConflictDocument, type ConflictChoice } from "../src/conflict/conflict-parser";

vi.mock("obsidian", () => ({
  ItemView: class {},
  MarkdownRenderer: { render: vi.fn() },
  Notice: class {},
  TFile: class {},
  Modal: class {},
  getLanguage: () => "en",
  setIcon: vi.fn()
}));
import { GitConflictResolverView } from "../src/views/conflict-resolver-view";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** A real merge conflict: the note as Git left it, and the three versions from the index. */
function conflict(base: string, ours: string, theirs: string, style = "merge") {
  const root = mkdtempSync(path.join(tmpdir(), "gnh-conflict-"));
  roots.push(root);
  const git = (...args: string[]): string => execFileSync("git", ["-C", root, "-c", "core.autocrlf=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const save = (text: string): void => { writeFileSync(path.join(root, "Note.md"), text); git("add", "."); git("commit", "-qm", "save"); };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Writer");
  git("config", "user.email", "writer@example.com");
  save(base);
  git("switch", "-qc", "phone");
  save(theirs);
  git("switch", "-q", "main");
  save(ours);
  try { git("-c", `merge.conflictStyle=${style}`, "merge", "phone"); } catch { /* the conflict */ }
  return {
    working: readFileSync(path.join(root, "Note.md"), "utf8"),
    ancestor: git("show", ":1:Note.md"), ours: git("show", ":2:Note.md"), theirs: git("show", ":3:Note.md")
  };
}

const resolve = (versions: ReturnType<typeof conflict>, choice: ConflictChoice): string => {
  const document = parseConflictDocument(versions.working, versions);
  expect(document.unreadable).toBe(false);
  return buildResolvedConflict(document, new Map(document.hunks.map((hunk) => [hunk.id, choice])));
};

describe("conflicts whose text looks like Git's own markers", () => {
  const base = "Start\n\nold\n\nEnd\n";
  const phone = "Start\n\nfrom the phone\n\nEnd\n";
  it.each([
    ["a long underlined title", "Decision\n==========\nWritten on the laptop"],
    ["an underline exactly as long as Git's divider", "Decision\n=======\nWritten on the laptop"],
    ["two such underlines", "One\n=======\nfirst\n\nTwo\n=======\nsecond"],
    ["a short underline", "Decision\n===\nWritten on the laptop"],
    ["an empty table row", "|||||||\nWritten on the laptop"],
    ["a quoted end marker", ">>>>>>> quoted\nWritten on the laptop"],
    ["long marker-like rows", "<<<<<<<<<< x\n>>>>>>>>>> y\nWritten on the laptop"]
  ])("keeps every line of either side: %s", (_name, text) => {
    const special = `Start\n\n${text}\n\nEnd\n`;
    for (const eol of ["\n", "\r\n"]) for (const style of ["merge", "diff3"]) {
      const windows = (value: string): string => value.replace(/\n/g, eol);
      const mine = conflict(windows(base), windows(special), windows(phone), style);
      expect(resolve(mine, "ours")).toBe(windows(special));
      expect(resolve(mine, "theirs")).toBe(windows(phone));
      const swapped = conflict(windows(base), windows(phone), windows(special), style);
      expect(resolve(swapped, "ours")).toBe(windows(phone));
      expect(resolve(swapped, "theirs")).toBe(windows(special));
      if (style === "diff3") expect(resolve(mine, "ancestor")).toBe(windows(base));
    }
    // Each case starts dozens of Git processes, which is slow on a busy machine.
  }, 60_000);

  it("leaves an example of a conflict in the note's own text alone", () => {
    const example = "```\n<<<<<<< HEAD\nexample one\n=======\nexample two\n>>>>>>> phone\n```\n\n";
    const versions = conflict(example + base, `${example}Start\n\nlaptop\n\nEnd\n`, example + phone);
    expect(parseConflictDocument(versions.working, versions).hunks).toHaveLength(1);
    expect(resolve(versions, "ours")).toBe(versions.ours);
    expect(resolve(versions, "theirs")).toBe(versions.theirs);
  });

  it("keeps lines that hold a Unicode line separator", () => {
    const text = `Start\u2028same line\n\nmine\n`;
    const versions = conflict("Start\u2028same line\n\nold\n", text, "Start\u2028same line\n\nphone\n");
    expect(resolve(versions, "ours")).toBe(text);
  });

  it("does not offer blocks when the markers cannot be told from the text", () => {
    const versions = conflict(base, "Start\n\nDecision\n=======\nlaptop\n\nEnd\n", phone);
    // Edited by hand since, so neither side matches what Git has for it.
    const edited = versions.working.replace("laptop", "laptop, edited").replace("from the phone", "from the phone, edited");
    const document = parseConflictDocument(edited, versions);
    expect(document.unreadable).toBe(true);
    expect(document.hunks).toHaveLength(0);
    expect(buildResolvedConflict(document, new Map())).toBe(edited);
    expect(parseConflictDocument("a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n").unreadable).toBe(true);
  });
});

interface Internals {
  setFile: (file: unknown) => Promise<void>;
  loadConflict: () => Promise<void>;
  choices: Map<number, ConflictChoice>;
  wholeFileChoice: string | null;
  isFullyResolved: () => boolean;
  resolvedContent: () => string;
}
const hunk = (name: string): string => `<<<<<<< HEAD\nours ${name}\n=======\ntheirs ${name}\n>>>>>>> phone\n`;
function resolver(initial: string) {
  const versions = { working: initial, ancestor: "base", ours: "ours", theirs: "theirs" };
  const view = Object.create(GitConflictResolverView.prototype) as Internals;
  Object.assign(view, {
    plugin: { gitClient: { getConflictVersions: async () => ({ ...versions }) } },
    choices: new Map(), wholeFileChoice: null, applied: false, generation: 0, render: vi.fn()
  });
  return { view, versions };
}

describe("a choice stays with its own conflict", () => {
  it("drops the choice of a conflict fixed by hand instead of giving it to the next one", async () => {
    const { view, versions } = resolver(`${hunk("1")}\ntext\n\n${hunk("2")}`);
    await view.setFile({});
    view.choices.set(1, "theirs");
    versions.working = `fixed by hand\n\ntext\n\n${hunk("2")}`;
    await view.loadConflict();
    expect([...view.choices]).toEqual([]);
    expect(view.isFullyResolved()).toBe(false);
  });

  it("follows a conflict that moved, and forgets one whose text changed or is not unique", async () => {
    const { view, versions } = resolver(`${hunk("1")}\n${hunk("2")}\n${hunk("same")}\n${hunk("same")}`);
    await view.setFile({});
    for (const [id, choice] of [[1, "ours"], [2, "both"], [3, "ours"], [4, "theirs"]] as const) view.choices.set(id, choice);
    versions.working = `${hunk("1 edited")}\n${hunk("new")}\n${hunk("2")}\n${hunk("same")}`;
    await view.loadConflict();
    expect([...view.choices]).toEqual([[3, "both"]]);
  });

  it("keeps all choices when nothing changed", async () => {
    const { view } = resolver(`${hunk("same")}\n${hunk("same")}`);
    await view.setFile({});
    view.choices.set(1, "ours").set(2, "theirs");
    await view.loadConflict();
    expect([...view.choices]).toEqual([[1, "ours"], [2, "theirs"]]);
  });

  it("forgets a choice when Git's versions now split the same text differently", async () => {
    const { view, versions } = resolver("<<<<<<< HEAD\nA\n=======\nB\n=======\nC\n>>>>>>> phone\n");
    Object.assign(versions, { ours: "A\n", theirs: "B\n=======\nC\n" });
    await view.setFile({});
    view.choices.set(1, "ours");
    expect(view.resolvedContent()).toBe("A\n");
    Object.assign(versions, { ours: "A\n=======\nB\n", theirs: "C\n" });
    await view.loadConflict();
    expect([...view.choices]).toEqual([]);
  });

  it("forgets a whole-version choice when the note or that version changed", async () => {
    const { view, versions } = resolver("no markers\n");
    await view.setFile({});
    view.wholeFileChoice = "ours";
    await view.loadConflict();
    expect(view.wholeFileChoice).toBe("ours");
    versions.ours = "ours, another merge";
    await view.loadConflict();
    expect(view.wholeFileChoice).toBeNull();
    view.wholeFileChoice = "ours";
    versions.working = "edited by hand\n";
    await view.loadConflict();
    expect(view.wholeFileChoice).toBeNull();
  });
});
