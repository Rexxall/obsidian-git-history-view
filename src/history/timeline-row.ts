/**
 * What a timeline row says and what it compares against, shared by the default rows, the raw commit
 * rows and the members of an expanded group, so the three read the same and screen readers hear what
 * the row shows.
 */
import type { GitCommitVersion } from "../models";
import { tr } from "../i18n";
import { changeExcerpt, isGenericSubject, type ChangeExcerpt } from "./change-excerpt";

/** The version a commit's change is measured from. */
export type ExcerptBase =
  | { kind: "root" }
  | { kind: "version"; hash: string; path: string; commit?: GitCommitVersion };

/**
 * The version before `oldest` in this note's own history: its first parent when Git said which one
 * (the log interleaves branches, so the next entry can belong to another branch), otherwise the next
 * entry of the full, unfiltered log. Null when it is not known yet (the log was cut off just there).
 */
export function excerptBase(
  commits: readonly GitCommitVersion[],
  oldest: GitCommitVersion,
  hasMoreHistory: boolean
): ExcerptBase | null {
  const index = commits.findIndex((commit) => commit.hash === oldest.hash);
  const next = index >= 0 ? commits[index + 1] : undefined;
  // The note's path at the parent: a rename's old path, which Git gives with the rename.
  const parentPath = oldest.previousPath
    ?? (["R", "C"].includes(oldest.changeType) && next ? next.historicalPath : oldest.historicalPath);
  const parent = oldest.noteParentHash ?? oldest.parentHashes?.[0];
  if (oldest.blobBefore !== undefined && /^0+$/.test(oldest.blobBefore)) return { kind: "root" };
  // The parent itself, when the note's log lists it: the version the commit was made from.
  const parentCommit = parent ? commits.find((commit) => commit.hash === parent) : undefined;
  if (parentCommit) return { kind: "version", hash: parentCommit.hash, path: parentCommit.historicalPath, commit: parentCommit };
  if (oldest.noteParentHash !== undefined && parent) return { kind: "version", hash: parent, path: parentPath };
  if (oldest.blobBefore !== undefined) {
    // The parent only touched other files: the blob the commit started from names the version. In a
    // straight history it is the next entry, and no other text has to be read.
    const older = index >= 0 ? commits.slice(index + 1) : [];
    const listed = older.find((commit) => commit.blobAfter === oldest.blobBefore);
    if (listed) return { kind: "version", hash: listed.hash, path: listed.historicalPath, commit: listed };
    return parent ? { kind: "version", hash: parent, path: parentPath } : null;
  }
  if (oldest.parentHashes) {
    if (!parent || oldest.changeType === "A") return { kind: "root" };
    const listed = next?.hash === parent ? next : commits.find((commit) => commit.hash === parent);
    if (listed) return { kind: "version", hash: listed.hash, path: listed.historicalPath, commit: listed };
    return { kind: "version", hash: parent, path: parentPath };
  }
  if (next) return { kind: "version", hash: next.hash, path: next.historicalPath, commit: next };
  return index >= 0 && !hasMoreHistory ? { kind: "root" } : null;
}

/** Key for text read at a version that may not be in the log (a parent on another branch). */
export function versionContentKey(hash: string, path: string): string {
  return `${hash}\n${path}`;
}

/**
 * What the versions from `oldest` up to `newest` changed, from text already read; null while a side
 * is still unread.
 */
export function excerptForVersions(
  commits: readonly GitCommitVersion[],
  newest: GitCommitVersion,
  oldest: GitCommitVersion,
  hasMoreHistory: boolean,
  read: (hash: string, path: string) => string | undefined
): ChangeExcerpt | null {
  const newer = read(newest.hash, newest.historicalPath);
  if (newer === undefined) return null;
  const base = excerptBase(commits, oldest, hasMoreHistory);
  if (!base) return null;
  if (base.kind === "root") return changeExcerpt(undefined, newer);
  const older = read(base.hash, base.path);
  return older === undefined ? null : changeExcerpt(older, newer);
}

/** The excerpt as words; empty for an unchanged version, which shows no line. */
export function excerptLabel(excerpt: ChangeExcerpt): string {
  switch (excerpt.kind) {
    case "properties": return excerpt.text ? tr(`属性 ${excerpt.text}`, `Properties: ${excerpt.text}`) : tr("属性", "Properties");
    case "created": return excerpt.text ? tr(`新建 · ${excerpt.text}`, `New · ${excerpt.text}`) : tr("新建", "New");
    case "blank": return tr("只改了空行或格式", "Blank lines or formatting only");
    case "unchanged": return "";
    case "formatted": return tr(`改了格式 · ${excerpt.text}`, `Formatting · ${excerpt.text}`);
    default: return excerpt.text;
  }
}

/** The excerpt as a screen reader should hear it: the + and − marks are hidden, so say them. */
function spokenExcerpt(excerpt: ChangeExcerpt): string {
  const text = excerptLabel(excerpt);
  if (excerpt.kind === "added") return tr(`新增：${text}`, `Added: ${text}`);
  if (excerpt.kind === "removed") return tr(`删除：${text}`, `Removed: ${text}`);
  return text;
}

export interface TimelineRowInput {
  /** The row's own title: a group summary, a milestone, a rename label, or the commit subject. */
  summary: string;
  /** The commit subject behind it (the newest commit's, for a group). */
  subject: string;
  commitCount: number;
  /** Milestones, renames and copies keep their own title. */
  keepsSummary: boolean;
  excerpt: ChangeExcerpt | null;
}

export interface TimelineRowText {
  /** The change sentence is the title, in place of the summary. */
  changeIsTitle: boolean;
  /** The excerpt to show, as title or under it; null when there is none to show. */
  excerpt: ChangeExcerpt | null;
  /** Backup rows say nothing about who wrote them, since one person's backup tool wrote them all. */
  showAuthor: boolean;
  /** Accessible name for the row: what it shows, any states shown on it (`extras`), then `time`. */
  label: (time: string, extras?: readonly string[]) => string;
}

/** Title, excerpt and accessible name for one timeline row. */
export function timelineRowText(input: TimelineRowInput): TimelineRowText {
  const excerpt = input.excerpt && input.excerpt.kind !== "unchanged" ? input.excerpt : null;
  const changeIsTitle = !!excerpt
    && !input.keepsSummary
    && (input.commitCount > 1 || isGenericSubject(input.subject));
  return {
    changeIsTitle,
    excerpt,
    // A backup tool's rows never name the author: one person's tool wrote them all.
    showAuthor: !changeIsTitle && !isGenericSubject(input.subject),
    label: (time, extras = []) => [
      changeIsTitle ? "" : input.summary,
      excerpt ? spokenExcerpt(excerpt) : "",
      excerpt?.heading ? tr(`位于 ${excerpt.heading}`, `in ${excerpt.heading}`) : "",
      ...extras,
      time
    ].filter(Boolean).join(", ")
  };
}

/** The title a raw commit gets: what Git says happened to the file for renames and copies, else its subject. */
export function rawCommitSummary(commit: GitCommitVersion): string {
  if (commit.changeType === "R") return tr("重命名笔记", "Renamed note");
  if (commit.changeType === "C") return tr("从其他笔记复制", "Copied from another note");
  return commit.subject || tr("（无提交说明）", "(no commit message)");
}
