import type {
  EffectiveVersionGroup,
  FileReviewState,
  GitCommitVersion
} from "../models";
import {
  milestonesForCommit
} from "./milestones";
import { tr } from "../i18n";
import { AUTO_BACKUP_SUBJECT } from "./change-excerpt";

const SESSION_WINDOW_MS = 45 * 60 * 1000;
const MAX_GROUP_CHANGE_SIZE = 160;
// With this few versions every one stays its own row: a fresh repository with two quick commits
// would otherwise show one merged row labelled with the newest state, hiding the version before a deletion.
const FEW_VERSIONS = 5;

export function contentFingerprint(content: string): string {
  let hash = 2166136261;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${content.length.toString(36)}-${(hash >>> 0).toString(36)}`;
}

/** The characters `\s` matches, the same set 0.15.0 collapsed. */
function isSpace(code: number): boolean {
  if (code > 32 && code < 160) return false;
  return code === 32 || (code >= 9 && code <= 13) || code === 160 || code === 0x1680
    || (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029
    || code === 0x202f || code === 0x205f || code === 0x3000 || code === 0xfeff;
}

/** A list item (`- `, `* `, `+ `, `1. `, `1) `) starts at `index`. */
function listItemAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  let cursor = index;
  if (code === 45 || code === 42 || code === 43) cursor += 1;
  else {
    while (cursor < text.length && text.charCodeAt(cursor) >= 48 && text.charCodeAt(cursor) <= 57) cursor += 1;
    if (cursor === index || (text[cursor] !== "." && text[cursor] !== ")")) return false;
    cursor += 1;
  }
  const after = text.charCodeAt(cursor);
  return after === 32 || after === 9;
}

/**
 * Skips the whitespace run at `index` (up to `end`). Returns where it stops and, when the run ends a
 * line and the next line is a list item, that item's indentation (its level); -1 otherwise.
 */
function skipSpace(text: string, index: number, end: number): { stop: number; level: number } {
  let cursor = index;
  let lineStart = index === 0 ? 0 : -1;
  while (cursor < end && isSpace(text.charCodeAt(cursor))) {
    const code = text.charCodeAt(cursor);
    if (code === 10 || code === 13) lineStart = cursor + 1;
    cursor += 1;
  }
  if (lineStart < 0 || cursor >= text.length || !listItemAt(text, cursor)) return { stop: cursor, level: -1 };
  let level = 0;
  for (let position = lineStart; position < cursor; position += 1) level += text.charCodeAt(position) === 9 ? 4 : 1;
  return { stop: cursor, level };
}

const CHUNK = 4096;

/** Length of the common start of two strings, compared natively a chunk at a time. */
function commonPrefix(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let index = 0;
  while (index + CHUNK <= limit && a.slice(index, index + CHUNK) === b.slice(index, index + CHUNK)) index += CHUNK;
  while (index < limit && a.charCodeAt(index) === b.charCodeAt(index)) index += 1;
  return index;
}

function commonSuffix(a: string, b: string, limit: number): number {
  let length = 0;
  while (length + CHUNK <= limit && a.slice(a.length - length - CHUNK, a.length - length) === b.slice(b.length - length - CHUNK, b.length - length)) length += CHUNK;
  while (length < limit && a.charCodeAt(a.length - 1 - length) === b.charCodeAt(b.length - 1 - length)) length += 1;
  return length;
}

/**
 * The two texts differ only in whitespace: runs of spaces, line breaks and blank lines count as one
 * space, as in 0.15.0, except a list item's indentation, which decides its level. The shared start and
 * end are skipped natively, and only the middle is walked, without building normalized copies.
 */
export function sameIgnoringSpace(a: string, b: string): boolean {
  if (a === b) return true;
  let start = commonPrefix(a, b);
  // Back up to the start of the line (whether it opens a list item depends on what follows), then to
  // the end of the last shared word, so a whitespace run is never cut in two.
  start = Math.max(a.lastIndexOf("\n", start - 1), a.lastIndexOf("\r", start - 1)) + 1;
  while (start > 0 && isSpace(a.charCodeAt(start - 1))) start -= 1;
  const suffix = commonSuffix(a, b, Math.min(a.length, b.length) - start);
  let endA = a.length - suffix;
  let endB = b.length - suffix;
  // Move forward to the start of the next shared word, for the same reason.
  while (endA < a.length && isSpace(a.charCodeAt(endA))) {
    endA += 1;
    endB += 1;
  }
  let i = start;
  let j = start;
  for (;;) {
    const aSpace = i < endA && isSpace(a.charCodeAt(i));
    const bSpace = j < endB && isSpace(b.charCodeAt(j));
    if (aSpace || bSpace || i === 0) {
      const left = skipSpace(a, i, endA);
      const right = skipSpace(b, j, endB);
      const leading = i === 0;
      i = left.stop;
      j = right.stop;
      // Whitespace at the very start or end of a note counts as none; between words both sides need it.
      const atEdge = leading || (i >= a.length && j >= b.length);
      if (!atEdge && aSpace !== bSpace) return false;
      if (left.level !== right.level) return false;
    }
    if (i >= endA || j >= endB) return i >= endA && j >= endB;
    if (a.charCodeAt(i) !== b.charCodeAt(j)) return false;
    i += 1;
    j += 1;
  }
}

function authoredTime(commit: GitCommitVersion): number {
  const value = new Date(commit.authoredAt).getTime();
  return Number.isFinite(value) ? value : 0;
}

function changeSize(commit: GitCommitVersion): number {
  return commit.addedLines + commit.deletedLines;
}

function isSpecial(commit: GitCommitVersion, state: FileReviewState): boolean {
  return ["R", "C"].includes(commit.changeType)
    || state.reviewCheckpoint?.commitHash === commit.hash
    || milestonesForCommit(state, commit.hash).length > 0;
}

/**
 * Only a straight line of edits is one group; otherwise the group's net change would mix two branches.
 * A merge never joins. When the newer commit's parent is in the note's log it must be the older one;
 * when the parent only touched other files, the newer commit must start from the older one's text.
 */
function followsDirectly(newer: GitCommitVersion, older: GitCommitVersion, listed: ReadonlySet<string>): boolean {
  const parents = newer.parentHashes;
  if (parents && parents.length > 1) return false;
  if (newer.noteParentHash !== undefined) return newer.noteParentHash === older.hash;
  const parent = parents?.[0];
  if (parent && listed.has(parent)) return parent === older.hash;
  return !(newer.blobBefore && older.blobAfter && newer.blobBefore !== older.blobAfter);
}

function canJoin(
  newer: GitCommitVersion,
  older: GitCommitVersion,
  currentSize: number,
  state: FileReviewState,
  contents?: ReadonlyMap<string, string>,
  sessionJoin = true,
  listed: ReadonlySet<string> = new Set()
): { join: boolean; duplicate: boolean; whitespaceOnly: boolean } {
  if (isSpecial(newer, state) || isSpecial(older, state)) {
    return { join: false, duplicate: false, whitespaceOnly: false };
  }
  if (!followsDirectly(newer, older, listed)) return { join: false, duplicate: false, whitespaceOnly: false };
  const newerContent = contents?.get(newer.hash);
  const olderContent = contents?.get(older.hash);
  const exactDuplicate = newerContent !== undefined && olderContent !== undefined && newerContent === olderContent;
  const whitespaceOnly = !exactDuplicate
    && newerContent !== undefined
    && olderContent !== undefined
    && sameIgnoringSpace(newerContent, olderContent);
  if (exactDuplicate || whitespaceOnly) {
    return { join: true, duplicate: exactDuplicate, whitespaceOnly };
  }
  const closeInTime = Math.abs(authoredTime(newer) - authoredTime(older)) <= SESSION_WINDOW_MS;
  const sameAuthor = newer.authorEmail === older.authorEmail || newer.authorName === older.authorName;
  const looksAutomated = AUTO_BACKUP_SUBJECT.test(newer.subject) || AUTO_BACKUP_SUBJECT.test(older.subject);
  const bothSmall = changeSize(newer) <= 24 && changeSize(older) <= 24;
  const underLimit = currentSize + changeSize(older) <= MAX_GROUP_CHANGE_SIZE;
  return {
    join: sessionJoin && closeInTime && sameAuthor && underLimit && (looksAutomated || bothSmall),
    duplicate: false,
    whitespaceOnly: false
  };
}

function summarize(
  commits: GitCommitVersion[],
  state: FileReviewState,
  duplicateCount: number,
  whitespaceOnlyCount: number
): string {
  const representative = commits[0]!;
  const milestone = milestonesForCommit(state, representative.hash, {
    includeReviewCheckpoint: false
  })[0];
  if (milestone) return milestone.label;
  if (representative.changeType === "R") return tr("重命名笔记", "Renamed note");
  if (representative.changeType === "C") return tr("从其他笔记复制", "Copied from another note");
  if (commits.length > 1) {
    const noise = duplicateCount + whitespaceOnlyCount;
    return noise === commits.length - 1
      ? tr(`保留 1 个有效内容 · 折叠 ${noise} 个重复版本`, `1 effective version kept · ${noise} duplicates folded`)
      : tr(`合并 ${commits.length} 次连续编辑`, `${commits.length} consecutive edits merged`);
  }
  if (whitespaceOnlyCount > 0) return tr("仅格式或空格变化", "Formatting or whitespace only");
  return representative.subject || tr("无提交说明", "No commit message");
}

export function groupEffectiveVersions(
  commits: GitCommitVersion[],
  state: FileReviewState,
  contents?: ReadonlyMap<string, string>
): EffectiveVersionGroup[] {
  const groups: EffectiveVersionGroup[] = [];
  const sessionJoin = commits.length > FEW_VERSIONS;
  const listed = new Set(commits.map((commit) => commit.hash));
  for (const commit of commits) {
    const current = groups.at(-1);
    if (!current) {
      groups.push({
        id: commit.hash,
        commits: [commit],
        representative: commit,
        oldest: commit,
        addedLines: commit.addedLines,
        deletedLines: commit.deletedLines,
        duplicateCount: 0,
        whitespaceOnlyCount: 0,
        summary: summarize([commit], state, 0, 0),
        isMilestone: isSpecial(commit, state)
      });
      continue;
    }

    const decision = canJoin(
      current.oldest,
      commit,
      current.addedLines + current.deletedLines,
      state,
      contents,
      sessionJoin,
      listed
    );
    if (!decision.join) {
      groups.push({
        id: commit.hash,
        commits: [commit],
        representative: commit,
        oldest: commit,
        addedLines: commit.addedLines,
        deletedLines: commit.deletedLines,
        duplicateCount: 0,
        whitespaceOnlyCount: 0,
        summary: summarize([commit], state, 0, 0),
        isMilestone: isSpecial(commit, state)
      });
      continue;
    }

    current.commits.push(commit);
    current.oldest = commit;
    current.addedLines += commit.addedLines;
    current.deletedLines += commit.deletedLines;
    if (decision.duplicate) current.duplicateCount += 1;
    if (decision.whitespaceOnly) current.whitespaceOnlyCount += 1;
    current.summary = summarize(
      current.commits,
      state,
      current.duplicateCount,
      current.whitespaceOnlyCount
    );
  }
  return groups;
}

export function groupsSinceCheckpoint(
  groups: EffectiveVersionGroup[],
  checkpointHash?: string
): EffectiveVersionGroup[] {
  if (!checkpointHash) return [];
  const index = groups.findIndex((group) => group.commits.some((commit) => commit.hash === checkpointHash));
  return index < 0 ? groups : groups.slice(0, index);
}
