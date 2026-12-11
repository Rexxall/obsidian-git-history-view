import { describe, expect, it } from "vitest";
import type { GitCommitVersion } from "../src/models";
import { parseGitLog } from "../src/git/parse-log";
import { changeExcerpt } from "../src/history/change-excerpt";
import { groupEffectiveVersions } from "../src/history/version-groups";
import { excerptBase, timelineRowText } from "../src/history/timeline-row";

function commit(hash: string, subject: string, extra: Partial<GitCommitVersion> = {}): GitCommitVersion {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    authorName: "Writer",
    authorEmail: "writer@example.com",
    authoredAt: "2026-12-10T10:00:00+09:00",
    subject,
    historicalPath: "Note.md",
    changeType: "M",
    addedLines: 1,
    deletedLines: 0,
    trailers: {},
    ...extra
  };
}

const blob = (n: number): string => n.toString(16).padStart(40, "0");
const ZERO = "0".repeat(40);

describe("excerpts, second review", () => {
  it("does not call a kept line new when more than 200 lines around it were deleted", () => {
    const above = Array.from({ length: 101 }, (_, index) => `above ${index}`);
    const below = Array.from({ length: 101 }, (_, index) => `below ${index}`);
    expect(changeExcerpt([...above, "保留", ...below, ""].join("\n"), "保留\n")).toMatchObject({ kind: "removed", text: "above 0" });
  });

  it("calls a ticked task or added bold a formatting change, not a deletion", () => {
    expect(changeExcerpt("- [ ] Review\n", "- [x] Review\n")).toMatchObject({ kind: "formatted", text: "Review" });
    expect(changeExcerpt("Release\n", "**Release**\n")).toMatchObject({ kind: "formatted", text: "Release" });
  });

  it("shows an embedded section of the same note", () => {
    expect(changeExcerpt("a\n", "a\n![[#Overview]]\n")).toMatchObject({ kind: "added", text: "#Overview" });
  });

  it("does not take a one-line inline code span for a code fence", () => {
    const older = "## 旧章\n\n```code```\n\n## 新章\n\nx\n";
    expect(changeExcerpt(older, `${older}新增一句。\n`)).toMatchObject({ kind: "added", heading: "新章" });
  });
});

describe("reading the log with --raw", () => {
  it("keeps each commit's blobs and a rename's old path", () => {
    const raw = [
      `\u001e${"b".repeat(40)}\u001fbbbbbbb\u001fW\u001fw@x\u001f2026-12-10T10:00:00+09:00\u001fvault backup\u001f\u001f${"a".repeat(40)}\u001d`,
      "",
      `:100644 100644 ${blob(1)} ${blob(2)} R090\tA.md\tB.md`,
      `\u001e${"a".repeat(40)}\u001faaaaaaa\u001fW\u001fw@x\u001f2026-12-09T10:00:00+09:00\u001fCreate\u001f\u001f\u001d`,
      "",
      `:000000 100644 ${ZERO} ${blob(1)} A\tA.md`
    ].join("\n");
    const [renamed, created] = parseGitLog(raw, "B.md");
    expect(renamed).toMatchObject({ changeType: "R", historicalPath: "B.md", previousPath: "A.md", blobBefore: blob(1), blobAfter: blob(2) });
    expect(created).toMatchObject({ changeType: "A", historicalPath: "A.md", blobBefore: ZERO, blobAfter: blob(1) });
  });
});

describe("the version a row compares against, second review", () => {
  it("finds the listed version a commit was made from by its blob, with no extra read", () => {
    const newer = commit("cccccccc", "vault backup", { parentHashes: ["ffffffff"], blobBefore: blob(1), blobAfter: blob(2) });
    const older = commit("aaaaaaaa", "Create", { parentHashes: [], changeType: "A", blobBefore: ZERO, blobAfter: blob(1) });
    expect(excerptBase([newer, older], newer, false)).toMatchObject({ kind: "version", commit: older });
  });

  it("asks the parent for a rename's old path at the end of the read window", () => {
    const renamed = commit("bbbbbbbb", "vault backup", { changeType: "R", historicalPath: "B.md", previousPath: "A.md", parentHashes: ["aaaaaaaa"], blobBefore: blob(1), blobAfter: blob(2) });
    expect(excerptBase([renamed], renamed, true)).toEqual({ kind: "version", hash: "aaaaaaaa", path: "A.md" });
  });
});

describe("grouping, second review", () => {
  it("does not merge edits made on two parallel branches", () => {
    const times = ["10:05", "10:04", "10:03", "10:02", "10:01", "10:00"];
    // b1 and b2 were both made from v0; the rest are a straight line.
    const chain = [
      commit("c5000000", "vault backup", { blobBefore: blob(4), blobAfter: blob(5) }),
      commit("c4000000", "vault backup", { blobBefore: blob(3), blobAfter: blob(4) }),
      commit("c3000000", "vault backup", { blobBefore: blob(0xb2), blobAfter: blob(3) }),
      commit("b2000000", "vault backup", { blobBefore: blob(1), blobAfter: blob(0xb2) }),
      commit("b1000000", "vault backup", { blobBefore: blob(1), blobAfter: blob(0xb1) }),
      commit("v0000000", "vault backup", { changeType: "A", blobBefore: ZERO, blobAfter: blob(1) })
    ].map((item, index) => ({ ...item, authoredAt: `2026-12-10T${times[index]}:00+09:00` }));
    const groups = groupEffectiveVersions(chain, {});
    const holding = groups.find((group) => group.commits.some((item) => item.hash === "b2000000"))!;
    expect(holding.commits.map((item) => item.hash)).not.toContain("b1000000");
  });

  it("folds a soft line break inside a paragraph, as 0.15.0 did", () => {
    const newer = commit("bbbbbbbb", "Edit", { authoredAt: "2026-12-10T10:05:00+09:00" });
    const older = commit("aaaaaaaa", "Edit", { authoredAt: "2026-12-10T10:00:00+09:00" });
    const contents = new Map([["aaaaaaaa", "Hello world\n"], ["bbbbbbbb", "Hello\nworld\n"]]);
    expect(groupEffectiveVersions([newer, older], {}, contents)).toHaveLength(1);
  });

  it("groups 100 long versions no slower than 0.15.0", () => {
    const body = Array.from({ length: 3999 }, (_, index) => `- Entry ${index} with a few words`).join("\n");
    const commits: GitCommitVersion[] = [];
    const contents = new Map<string, string>();
    for (let version = 0; version < 100; version += 1) {
      const hash = `c${String(version).padStart(7, "0")}`;
      commits.push(commit(hash, "vault backup", { authoredAt: new Date(Date.UTC(2026, 0, 100 - version)).toISOString() }));
      contents.set(hash, `${body}\nLast line ${version}\n`);
    }
    groupEffectiveVersions(commits, {}, contents);
    const started = performance.now();
    groupEffectiveVersions(commits, {}, contents);
    // 0.15.0 took about 160 ms on this machine; 23a2d5b about 225 ms.
    expect(performance.now() - started).toBeLessThan(120);
  });
});

describe("row text, second review", () => {
  it("leaves out the author of a backup tool's rename", () => {
    const row = timelineRowText({ summary: "重命名笔记", subject: "vault backup: 2", commitCount: 1, keepsSummary: true, excerpt: null });
    expect(row.showAuthor).toBe(false);
  });

  it("names a group's size and search match for screen readers", () => {
    const row = timelineRowText({ summary: "3 consecutive edits merged", subject: "Edit", commitCount: 3, keepsSummary: false, excerpt: changeExcerpt("a\n", "a\nb\n") });
    expect(row.label("10:00", ["3 次编辑", "正文命中"])).toContain("3 次编辑");
    expect(row.label("10:00", ["3 次编辑", "正文命中"])).toContain("正文命中");
  });
});

describe("sameIgnoringSpace", () => {
  // 0.15.0's rule (collapse every whitespace run) with a list item's indentation kept as a token.
  const reference = (text: string): string => text
    .replace(/(^|\n|\r)([ \t]*)(?=(?:[-*+]|\d+[.)])[ \t])/g, (_match, start: string, indent: string) =>
      `${start}\u0001${indent.replace(/\t/g, "    ").length}\u0001`)
    .replace(/\s+/g, " ")
    .trim();

  it("agrees with the plain rule on random texts", async () => {
    const { sameIgnoringSpace } = await import("../src/history/version-groups");
    const pieces = ["a", "b", " ", "  ", "\n", "\n\n", "\t", "- ", "  - ", "1. ", "x", "\r\n"];
    let seed = 7;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const make = (): string => Array.from({ length: Math.floor(random() * 12) }, () => pieces[Math.floor(random() * pieces.length)]).join("");
    for (let round = 0; round < 20000; round += 1) {
      const a = make();
      // Half the time, derive b from a by changing only whitespace, so equal pairs are common.
      const b = random() < 0.5 ? a.replace(/[ \t]+/g, () => [" ", "  ", "\t", "\n", ""][Math.floor(random() * 5)]!) : make();
      expect(sameIgnoringSpace(a, b), JSON.stringify([a, b])).toBe(reference(a) === reference(b));
    }
  });
});
