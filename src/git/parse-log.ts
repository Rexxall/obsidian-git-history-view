import type {
  GitCommittedChange,
  GitCommitVersion,
  GitFileStatus,
  GitLineStats,
  ReviewCommitSummary,
  GitWorkspaceChange
} from "../models";

const RECORD_SEPARATOR = "\u001e";
const FIELD_SEPARATOR = "\u001f";
const BODY_SEPARATOR = "\u001d";

interface NameStatusEntry {
  status: string;
  oldPath?: string;
  path: string;
  /** From `--raw`: the file's blob before and after the commit (all zeros when it did not exist). */
  blobBefore?: string;
  blobAfter?: string;
}

const LEADING_RECORD_SEPARATOR = new RegExp(`^${String.fromCharCode(0x1e)}`);

export interface GitZeroNumStatEntry extends GitLineStats {
  path: string;
  originalPath?: string;
}

export interface GitCommitMetadata {
  hash: string;
  shortHash: string;
  parentHashes: string[];
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  committedAt: string;
  subject: string;
  body: string;
}

/** One `--name-status` line, or one `--raw` line (`:mode mode blob blob STATUS\tpath`). */
function parseNameStatusLine(line: string): NameStatusEntry | null {
  const parts = line.split("\t");
  let status = parts[0]?.trim();
  if (!status) return null;
  let blobs: { blobBefore: string; blobAfter: string } | null = null;
  // A combined diff of a merge (`::mode mode mode blob blob blob MM`) names no single parent; skip it.
  if (status.startsWith("::")) return null;
  if (status.startsWith(":")) {
    const fields = status.slice(1).split(/\s+/);
    if (fields.length < 5) return null;
    blobs = { blobBefore: fields[2]!, blobAfter: fields[3]! };
    status = fields[4]!;
  }
  const entry = parseEntry(status, parts);
  return entry && blobs ? { ...entry, ...blobs } : entry;
}

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, "\"": 34, "\\": 92 };

/**
 * A path as Git printed it. Even with core.quotePath=false, a path holding a double quote, a backslash or
 * a control character is written in C quotes (`"Note \"1\".md"`), with octal escapes for other bytes.
 */
export function unquoteGitPath(path: string): string {
  if (path.length < 2 || !path.startsWith("\"") || !path.endsWith("\"")) return path;
  const bytes: number[] = [];
  const body = path.slice(1, -1);
  for (let index = 0; index < body.length; index += 1) {
    const character = body[index]!;
    if (character !== "\\") {
      bytes.push(...new TextEncoder().encode(character));
      continue;
    }
    const next = body[index + 1] ?? "";
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(index + 1, index + 4), 8));
      index += 3;
    } else {
      bytes.push(C_ESCAPES[next] ?? next.charCodeAt(0));
      index += 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function parseEntry(status: string, rawParts: string[]): NameStatusEntry | null {
  const parts = rawParts.map(unquoteGitPath);
  if ((status.startsWith("R") || status.startsWith("C")) && parts.length >= 3) {
    const oldPath = parts[1];
    const path = parts[2];
    if (!oldPath || !path) return null;
    return { status, oldPath, path };
  }

  const path = parts[1];
  if (!path) return null;
  return { status, path };
}

export function parseGitLog(raw: string, currentPath: string): GitCommitVersion[] {
  const commits: GitCommitVersion[] = [];
  let historicalPath = currentPath;

  for (const rawRecord of raw.split(RECORD_SEPARATOR)) {
    const record = rawRecord.replace(/^\r?\n/, "").trimEnd();
    if (!record) continue;

    const bodySeparator = record.indexOf(BODY_SEPARATOR);
    const firstNewline = record.indexOf("\n");
    const headerEnd = bodySeparator >= 0 ? bodySeparator : firstNewline;
    const header = headerEnd >= 0 ? record.slice(0, headerEnd) : record;
    const body =
      bodySeparator >= 0
        ? record.slice(bodySeparator + BODY_SEPARATOR.length).replace(/^\r?\n/, "")
        : firstNewline >= 0
          ? record.slice(firstNewline + 1)
          : "";
    const fields = header.split(FIELD_SEPARATOR);
    if (fields.length < 6) continue;

    const [hash, shortHash, authorName, authorEmail, authoredAt, subject = "", messageBody = "", parents] =
      fields;
    if (!hash || !shortHash || !authorName || !authorEmail || !authoredAt) continue;

    const entries = body
      .split(/\r?\n/)
      .map(parseNameStatusLine)
      .filter((entry): entry is NameStatusEntry => entry !== null);

    const pathAtCommit = historicalPath;
    const relevantEntry =
      entries.find((entry) => entry.path === pathAtCommit) ??
      entries.find((entry) => entry.oldPath === pathAtCommit) ??
      entries[0];

    commits.push({
      hash,
      // `--no-abbrev` (used with `--raw` for blob ids) also expands `%h` to the full hash.
      shortHash: shortHash.length < hash.length ? shortHash : hash.slice(0, 7),
      authorName,
      authorEmail,
      authoredAt,
      subject,
      historicalPath: pathAtCommit,
      changeType: relevantEntry?.status.charAt(0) || "M",
      addedLines: 0,
      deletedLines: 0,
      trailers: parseCommitTrailers(messageBody),
      ...(parents === undefined ? {} : { parentHashes: parents.trim().split(/\s+/).filter(Boolean) }),
      ...(relevantEntry?.oldPath && relevantEntry.path === pathAtCommit ? { previousPath: relevantEntry.oldPath } : {}),
      ...(relevantEntry?.blobBefore ? { blobBefore: relevantEntry.blobBefore } : {}),
      ...(relevantEntry?.blobAfter ? { blobAfter: relevantEntry.blobAfter } : {})
    });

    const pathChange = entries.find(
      (entry) =>
        (entry.status.startsWith("R") || entry.status.startsWith("C"))
        && entry.path === historicalPath
        && entry.oldPath
    );
    if (pathChange?.oldPath) historicalPath = pathChange.oldPath;
  }

  return commits;
}

export function parseCommitTrailers(messageBody: string): Record<string, string> {
  const trailers: Record<string, string> = {};
  for (const line of messageBody.split(/\r?\n/)) {
    const match = /^([A-Za-z][A-Za-z0-9-]*):\s*(.+)$/.exec(line.trim());
    if (!match?.[1] || !match[2]) continue;
    const key = match[1].toLowerCase();
    if (["agent", "authority", "send-gate", "workflow-status"].includes(key)) {
      trailers[key] = match[2].trim();
    }
  }
  return trailers;
}

export function parseNumStatLog(raw: string): Map<string, GitLineStats> {
  const result = new Map<string, GitLineStats>();
  for (const rawRecord of raw.split(RECORD_SEPARATOR)) {
    const record = rawRecord.replace(/^\r?\n/, "").trim();
    if (!record) continue;
    const [hashLine, ...statLines] = record.split(/\r?\n/);
    const hash = hashLine?.trim();
    if (!hash) continue;

    let addedLines = 0;
    let deletedLines = 0;
    let binary = false;
    for (const line of statLines) {
      const [added, deleted] = line.split("\t");
      if (added === "-" || deleted === "-") {
        binary = true;
        continue;
      }
      const addedNumber = Number.parseInt(added ?? "", 10);
      const deletedNumber = Number.parseInt(deleted ?? "", 10);
      if (Number.isFinite(addedNumber)) addedLines += addedNumber;
      if (Number.isFinite(deletedNumber)) deletedLines += deletedNumber;
    }
    result.set(hash, { addedLines, deletedLines, binary });
  }
  return result;
}

export function parseSingleNumStat(raw: string): GitLineStats {
  let addedLines = 0;
  let deletedLines = 0;
  let binary = false;
  for (const line of raw.split(/\r?\n/)) {
    const [added, deleted] = line.split("\t");
    if (added === "-" || deleted === "-") {
      binary = true;
      continue;
    }
    const addedNumber = Number.parseInt(added ?? "", 10);
    const deletedNumber = Number.parseInt(deleted ?? "", 10);
    if (Number.isFinite(addedNumber)) addedLines += addedNumber;
    if (Number.isFinite(deletedNumber)) deletedLines += deletedNumber;
  }
  return { addedLines, deletedLines, binary };
}

export function parseNumStatByPath(raw: string): Map<string, GitLineStats> {
  const result = new Map<string, GitLineStats>();
  for (const line of raw.split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0];
    const deleted = parts[1];
    const filePath = parts.slice(2).join("\t");
    if (!filePath) continue;
    result.set(filePath, {
      addedLines: added === "-" ? 0 : Number.parseInt(added ?? "0", 10) || 0,
      deletedLines: deleted === "-" ? 0 : Number.parseInt(deleted ?? "0", 10) || 0,
      binary: added === "-" || deleted === "-"
    });
  }
  return result;
}

/**
 * Parses `git diff --numstat -z` / `git diff-tree --numstat -z` output.
 *
 * Git emits an ordinary path in the same NUL-delimited record as the two
 * counters. Rename and copy records instead leave that path empty and emit the
 * original and destination paths as the next two NUL-delimited records.
 */
export function parseZeroDelimitedNumStat(raw: string): GitZeroNumStatEntry[] {
  const records = raw.split("\0");
  const entries: GitZeroNumStatEntry[] = [];

  for (let index = 0; index < records.length; index += 1) {
    const header = records[index];
    if (!header) continue;

    const firstTab = header.indexOf("\t");
    const secondTab = firstTab < 0 ? -1 : header.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;

    const added = header.slice(0, firstTab);
    const deleted = header.slice(firstTab + 1, secondTab);
    let path = header.slice(secondTab + 1);
    let originalPath: string | undefined;

    if (!path) {
      originalPath = records[index + 1] || undefined;
      path = records[index + 2] || "";
      index += 2;
    }
    if (!path) continue;

    const entry: GitZeroNumStatEntry = {
      path,
      addedLines: added === "-" ? 0 : Number.parseInt(added, 10) || 0,
      deletedLines: deleted === "-" ? 0 : Number.parseInt(deleted, 10) || 0,
      binary: added === "-" || deleted === "-"
    };
    if (originalPath) entry.originalPath = originalPath;
    entries.push(entry);
  }

  return entries;
}

/**
 * Parses one commit formatted as:
 * `%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%cI%x1f%s%x1f%B`.
 */
export function parseCommitMetadata(raw: string): GitCommitMetadata | null {
  const record = raw
    .replace(LEADING_RECORD_SEPARATOR, "")
    .replace(/^\r?\n/, "")
    .replace(/\0+$/, "")
    .replace(/\r?\n$/, "");
  if (!record) return null;

  const fields: string[] = [];
  let remainder = record;
  for (let index = 0; index < 8; index += 1) {
    const separatorIndex = remainder.indexOf(FIELD_SEPARATOR);
    if (separatorIndex < 0) return null;
    fields.push(remainder.slice(0, separatorIndex));
    remainder = remainder.slice(separatorIndex + FIELD_SEPARATOR.length);
  }

  const [
    hash,
    shortHash,
    parents,
    authorName,
    authorEmail,
    authoredAt,
    committedAt,
    subject
  ] = fields;
  if (!hash || !shortHash || !authorName || !authorEmail || !authoredAt || !committedAt) {
    return null;
  }

  return {
    hash,
    shortHash,
    parentHashes: parents?.trim() ? parents.trim().split(/\s+/) : [],
    authorName,
    authorEmail,
    authoredAt,
    committedAt,
    subject: subject ?? "",
    body: remainder
  };
}

const CONFLICT_CODES = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

export function parseGitStatus(raw: string): GitFileStatus {
  const firstLine = raw.split(/\r?\n/).find((line) => line.length >= 2) ?? "";
  const code = firstLine.slice(0, 2);
  const untracked = code === "??";

  return {
    raw: firstLine,
    staged: !untracked && code.length === 2 && code[0] !== " ",
    unstaged: untracked || (code.length === 2 && code[1] !== " "),
    untracked,
    conflicted: CONFLICT_CODES.has(code)
  };
}

export function parseWorkspaceStatus(raw: string): GitWorkspaceChange[] {
  const records = raw.split("\0");
  const changes: GitWorkspaceChange[] = [];

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record || record.length < 4) continue;
    const indexStatus = record[0] ?? " ";
    const workTreeStatus = record[1] ?? " ";
    const path = record.slice(3);
    let originalPath: string | undefined;

    if (
      indexStatus === "R"
      || indexStatus === "C"
      || workTreeStatus === "R"
      || workTreeStatus === "C"
    ) {
      originalPath = records[index + 1] || undefined;
      index += 1;
    }

    const code = `${indexStatus}${workTreeStatus}`;
    const untracked = code === "??";
    const change: GitWorkspaceChange = {
      path,
      indexStatus,
      workTreeStatus,
      untracked,
      conflicted: CONFLICT_CODES.has(code),
      addedLines: 0,
      deletedLines: 0
    };
    if (originalPath) change.originalPath = originalPath;
    changes.push(change);
  }

  return changes;
}

export function parseCommittedNameStatus(raw: string): GitCommittedChange[] {
  const records = raw.split("\0");
  const changes: GitCommittedChange[] = [];

  for (let index = 0; index < records.length; index += 1) {
    const status = records[index]?.trim();
    if (!status) continue;

    if (status.startsWith("R") || status.startsWith("C")) {
      const originalPath = records[index + 1];
      const path = records[index + 2];
      index += 2;
      if (!originalPath || !path) continue;
      changes.push({
        path,
        originalPath,
        changeType: status.charAt(0),
        addedLines: 0,
        deletedLines: 0
      });
      continue;
    }

    const path = records[index + 1];
    index += 1;
    if (!path) continue;
    changes.push({
      path,
      changeType: status.charAt(0),
      addedLines: 0,
      deletedLines: 0
    });
  }

  return changes;
}

export function parseLatestCommitByPath(raw: string): Map<string, ReviewCommitSummary> {
  const result = new Map<string, ReviewCommitSummary>();

  for (const rawRecord of raw.split(RECORD_SEPARATOR)) {
    const record = rawRecord.replace(/^\r?\n/, "").trimEnd();
    if (!record) continue;
    const bodySeparator = record.indexOf(BODY_SEPARATOR);
    const header = bodySeparator >= 0 ? record.slice(0, bodySeparator) : record;
    const body = bodySeparator >= 0 ? record.slice(bodySeparator + BODY_SEPARATOR.length) : "";
    const [hash, shortHash, authoredAt, subject = ""] = header.split(FIELD_SEPARATOR);
    if (!hash || !shortHash || !authoredAt) continue;
    const summary: ReviewCommitSummary = { hash, shortHash, authoredAt, subject };

    for (const line of body.replace(/^\r?\n/, "").split(/\r?\n/)) {
      const entry = parseNameStatusLine(line);
      if (!entry) continue;
      if (!result.has(entry.path)) result.set(entry.path, summary);
    }
  }

  return result;
}
