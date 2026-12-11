import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { GitCommitVersion } from "../src/models";
import { GIT_LOG_FORMAT } from "../src/git/git-client";
import { parseGitLog } from "../src/git/parse-log";
import { changeExcerpt } from "../src/history/change-excerpt";
import { calendarDaysAgo, rowShowsDate } from "../src/history/relative-time";
import { groupEffectiveVersions } from "../src/history/version-groups";
import {
  excerptBase,
  excerptForVersions,
  rawCommitSummary,
  timelineRowText
} from "../src/history/timeline-row";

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

const repository = mkdtempSync(path.join(tmpdir(), "gnh-merge-history-"));
afterAll(() => rmSync(repository, { recursive: true, force: true }));

describe("the version a row compares against", () => {
  it("uses the real parent when the log interleaves another branch", () => {
    const run = (args: string[], date?: string): string => execFileSync("git", ["-C", repository, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) }
    });
    run(["init", "-q"]);
    run(["config", "user.name", "Merge Test"]);
    run(["config", "user.email", "merge@example.com"]);
    const note = path.join(repository, "README.md");
    writeFileSync(note, "<picture>\n\nintro\n\nbody\n\nend\n");
    run(["add", "README.md"]);
    run(["commit", "-q", "-m", "Base"], "2026-12-01T10:00:00Z");
    const main = run(["branch", "--show-current"]).trim();
    run(["checkout", "-q", "-b", "feature"]);
    writeFileSync(note, "<picture>\n\nintro\n\nbody\n\nend\n\n## Use it from your AI agent\n");
    run(["commit", "-qam", "Add an agent skill"], "2026-12-03T10:00:00Z");
    run(["checkout", "-q", main]);
    writeFileSync(note, "intro\n\nbody\n\nend\n");
    run(["commit", "-qam", "Drop the picture"], "2026-12-02T10:00:00Z");
    run(["merge", "-q", "--no-edit", "feature"], "2026-12-04T10:00:00Z");

    const raw = run(["-c", "core.quotePath=false", "log", "--follow", "--find-renames", `--format=${GIT_LOG_FORMAT}`, "--name-status", "--", "README.md"]);
    const commits = parseGitLog(raw, "README.md");
    const subjects = commits.map((item) => item.subject);
    const feature = commits[subjects.indexOf("Add an agent skill")]!;
    const base = commits[subjects.indexOf("Base")]!;
    // The log's next entry after the feature commit is the main-branch commit, not its parent.
    expect(commits[subjects.indexOf("Add an agent skill") + 1]?.subject).toBe("Drop the picture");
    expect(feature.parentHashes).toEqual([base.hash]);

    const read = (hash: string, file: string): string => run(["show", `${hash}:${file}`]);
    const logNext = commits[subjects.indexOf("Add an agent skill") + 1]!;
    // 0.15.0 compared with the log's next entry and reported the other branch's removal as an addition.
    expect(changeExcerpt(read(logNext.hash, "README.md"), read(feature.hash, "README.md")).text).toBe("<picture>");
    expect(excerptBase(commits, feature, false)).toMatchObject({ kind: "version", hash: base.hash });
    expect(excerptForVersions(commits, feature, feature, false, read)).toMatchObject({ kind: "added", text: "Use it from your AI agent" });

    // Read the way the timeline reads it (--raw): the blob the commit started from names its base.
    const rawLog = run(["-c", "core.quotePath=false", "log", "--follow", "--find-renames", `--format=${GIT_LOG_FORMAT}`, "--raw", "--no-abbrev", "--", "README.md"]);
    const rawCommits = parseGitLog(rawLog, "README.md");
    const rawFeature = rawCommits.find((item) => item.subject === "Add an agent skill")!;
    expect(rawFeature.blobBefore).toMatch(/^[0-9a-f]{40}$/);
    expect(excerptBase(rawCommits, rawFeature, false)).toMatchObject({ kind: "version", commit: { subject: "Base" } });
    expect(excerptForVersions(rawCommits, rawFeature, rawFeature, false, read)).toMatchObject({ kind: "added", text: "Use it from your AI agent" });
  });

  it("ignores search filters: the base is the next version of the full log", () => {
    // ticket A adds nothing, middle adds 临时, ticket C removes it again.
    const ticketC = commit("cccccccc", "ticket C", { parentHashes: ["bbbbbbbb"] });
    const middle = commit("bbbbbbbb", "middle", { parentHashes: ["aaaaaaaa"] });
    const ticketA = commit("aaaaaaaa", "ticket A", { parentHashes: [], changeType: "A" });
    const commits = [ticketC, middle, ticketA];
    expect(excerptBase(commits, ticketC, false)).toMatchObject({ kind: "version", commit: middle });
  });

  it("reads the parent of the last version the log window kept", () => {
    const last = commit("bbbbbbbb", "vault backup", { parentHashes: ["aaaaaaaa"] });
    expect(excerptBase([last], last, true)).toEqual({ kind: "version", hash: "aaaaaaaa", path: "Note.md" });
    const contents = new Map([["bbbbbbbb", "a\nb\n"], ["aaaaaaaa", "a\n"]]);
    expect(excerptForVersions([last], last, last, true, (hash) => contents.get(hash))).toMatchObject({ kind: "added", text: "b" });
  });

  it("falls back to the next log entry when Git gave no parents", () => {
    const newer = commit("bbbbbbbb", "two");
    const older = commit("aaaaaaaa", "one");
    expect(excerptBase([newer, older], newer, false)).toMatchObject({ commit: older });
    expect(excerptBase([newer, older], older, false)).toEqual({ kind: "root" });
    expect(excerptBase([newer, older], older, true)).toBeNull();
  });
});

describe("what a timeline row says", () => {
  const added = changeExcerpt("a\n", "a\nMeet Mika on Friday.\n");

  it("names the row by its change sentence for screen readers too", () => {
    const row = timelineRowText({ summary: "vault backup: 2026-12-10 10:00", subject: "vault backup: 2026-12-10 10:00", commitCount: 1, keepsSummary: false, excerpt: added });
    expect(row.changeIsTitle).toBe(true);
    expect(row.showAuthor).toBe(false);
    const label = row.label("12/10 10:00");
    expect(label).toContain("Meet Mika on Friday.");
    expect(label).toContain("新增");
    expect(label).not.toContain("vault backup");
    expect(label.endsWith("12/10 10:00")).toBe(true);
  });

  it("keeps a hand-written Sync… title and its author", () => {
    const row = timelineRowText({ summary: "Sync meeting moved to Friday", subject: "Sync meeting moved to Friday", commitCount: 1, keepsSummary: false, excerpt: added });
    expect(row.changeIsTitle).toBe(false);
    expect(row.showAuthor).toBe(true);
    expect(row.label("10:00")).toContain("Sync meeting moved to Friday");
    expect(row.label("10:00")).toContain("Meet Mika on Friday.");
  });

  it("titles a raw rename like the default row does", () => {
    const renamed = commit("bbbbbbbb", "vault backup: 2", { changeType: "R" });
    const unchanged = changeExcerpt("same\n", "same\n");
    const raw = timelineRowText({ summary: rawCommitSummary(renamed), subject: renamed.subject, commitCount: 1, keepsSummary: true, excerpt: unchanged });
    expect(rawCommitSummary(renamed)).toBe("重命名笔记");
    expect(raw.changeIsTitle).toBe(false);
    expect(raw.excerpt).toBeNull();
    expect(raw.label("10:00")).toBe("重命名笔记, 10:00");
  });
});

describe("row dates across a clock change", () => {
  it("counts the 25-hour day before a DST change as yesterday", () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const now = new Date("2026-11-02T12:00:00-05:00");
      const yesterday = new Date("2026-11-01T09:00:00-05:00");
      expect(calendarDaysAgo(yesterday, now)).toBe(1);
      expect(rowShowsDate(yesterday, now)).toBe(false);
      expect(rowShowsDate(new Date("2026-10-31T09:00:00-04:00"), now)).toBe(true);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe("whitespace folding", () => {
  it("does not fold a change of list level", () => {
    const newer = commit("bbbbbbbb", "Edit", { authoredAt: "2026-12-10T10:05:00+09:00" });
    const older = commit("aaaaaaaa", "Edit", { authoredAt: "2026-12-10T10:00:00+09:00" });
    const contents = new Map([["aaaaaaaa", "- parent\n  - child\n"], ["bbbbbbbb", "- parent\n- child\n"]]);
    expect(groupEffectiveVersions([newer, older], {}, contents)).toHaveLength(2);
  });

  it("still folds trailing spaces and blank lines", () => {
    const newer = commit("bbbbbbbb", "Edit", { authoredAt: "2026-12-10T10:05:00+09:00" });
    const older = commit("aaaaaaaa", "Edit", { authoredAt: "2026-12-10T10:00:00+09:00" });
    const contents = new Map([["aaaaaaaa", "- parent\n  - child\n"], ["bbbbbbbb", "- parent  \n\n  - child\n"]]);
    expect(groupEffectiveVersions([newer, older], {}, contents)).toHaveLength(1);
  });
});
