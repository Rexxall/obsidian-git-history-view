/**
 * One line that says what a version changed in this note: the first sentence it added, or the one it
 * removed, and the heading it sits under. Worked out from the two versions' text: the common start and
 * end are trimmed first, and only the middle is compared line by line, so it stays cheap for long notes
 * and needs no extra Git calls.
 */
import { diffArrays } from "diff";

/** `formatted`: a line kept its words and changed only Markdown marks (a ticked task, bold, a link). */
export type ChangeExcerptKind = "added" | "removed" | "formatted" | "properties" | "created" | "blank" | "unchanged";

export interface ChangeExcerpt {
  kind: ChangeExcerptKind;
  /** The sentence as a reader sees it: Markdown markers removed, spaces collapsed, at most MAX_EXCERPT characters. */
  text: string;
  /** The nearest heading above the change, without the # marks. */
  heading?: string | undefined;
}

const MAX_EXCERPT = 140;
// A middle with more edits than this is a rewrite; its first new line is a fair summary and a full
// line diff would cost more than it tells.
const MAX_EDITS = 200;

/** Commit subjects that come from backup tools; used to merge their commits into one row. */
export const AUTO_BACKUP_SUBJECT = /^(?:auto(?:matic)?[ -]?(?:backup|commit)|backup|vault backup|obsidian git backup|snapshot|sync|vault update|update notes?)\b/i;

/** Phrases only a backup tool writes, whatever follows them. */
const TOOL_PHRASE = /^(?:auto(?:matic)?[ -]?(?:backup|commit)|vault backup|obsidian git backup|vault update)\b/i;
/** Ordinary words a tool also uses; a person may start a title with them ("Sync meeting moved to Friday"). */
const TOOL_WORD = /^(?:backup|snapshot|sync|update notes?)\b(.*)$/i;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?/g;

/** The subject says nothing about this note: empty, or what a backup tool writes. */
export function isGenericSubject(subject: string): boolean {
  const trimmed = subject.trim();
  if (trimmed.length === 0 || TOOL_PHRASE.test(trimmed)) return true;
  const word = TOOL_WORD.exec(trimmed);
  if (!word) return false;
  const rest = word[1]!.trim();
  // "sync: …" is a tool's message; "Sync meeting moved" is a person's title.
  return rest.startsWith(":") || !/\p{L}/u.test(rest.replace(TIMESTAMP, ""));
}

function splitLines(content: string): string[] {
  return content.replace(/\r\n?/g, "\n").split("\n");
}

/** Index of the line after the closing `---` of a leading YAML block, or 0 when there is none. */
function frontmatterEnd(lines: string[]): number {
  if (lines[0]?.trim() !== "---") return 0;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]!.trim() === "---" || lines[index]!.trim() === "...") return index + 1;
  }
  return 0;
}

const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** The file name an embed or image points at, e.g. `figures/plot.png` → `plot.png`. */
function fileName(target: string): string {
  const path = target.trim().replace(/^<|>$/g, "").split(/\s+["'(]/)[0]!.split(/[?#]/)[0]!;
  const name = path.split("/").filter(Boolean).at(-1) ?? path;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** What an embed shows: a file's name, or the heading or block of the same note (`#Overview`). */
function embedName(target: string): string {
  const trimmed = target.trim();
  if (trimmed.startsWith("#")) return trimmed;
  const [path, ...anchor] = trimmed.split("#");
  const name = path!.split("/").filter(Boolean).at(-1) ?? path!;
  return anchor.length > 0 ? `${name}#${anchor.join("#")}` : name;
}

/** The inside of a link's round brackets, with one level of brackets in it: `figure(1).png`. */
const LINK_TARGET = String.raw`((?:[^()]|\([^()]*\))*)`;
const EMBED = new RegExp(String.raw`!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\(${LINK_TARGET}\)`, "g");
const IMAGE = new RegExp(String.raw`!\[([^\]]*)\]\(${LINK_TARGET}\)`, "g");
const LINK = new RegExp(String.raw`\[([^\]]*)\]\(${LINK_TARGET}\)`, "g");

/** Two different attachments can have the same visible name or alt text. */
function attachmentTargets(line: string): string[] {
  return Array.from(line.matchAll(EMBED),
    (match) => match[1]?.trim() ?? match[2]!.trim().split(/\s+["'(]/)[0]!.replace(/^<|>$/g, "").split("?")[0]!);
}

/** A line as a reader sees it, at full length. */
function readableText(line: string): string {
  let text = line.trim();
  const heading = HEADING.exec(text);
  if (heading) text = heading[2]!;
  text = text
    .replace(/^(?:>\s*)+/, "")
    .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^\[[ xX/-]\]\s+/, "")
    // An embedded file or image shows as its name when it has no alt text.
    .replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_match, target: string) => embedName(target))
    .replace(IMAGE, (_match, alt: string, target: string) => alt.trim() || fileName(target))
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(LINK, "$1")
    .replace(/(\*\*|__|==|~~)(.+?)\1/g, "$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (/^(?:[-*_=]{3,}|`{3,}.*|~{3,}.*|\|?[\s:|-]+\|?)$/.test(text)) return "";
  return text;
}

function clip(text: string): string {
  return text.length > MAX_EXCERPT ? `${text.slice(0, MAX_EXCERPT - 1).trimEnd()}…` : text;
}

/** Strip the Markdown a reader does not see: list and quote markers, task boxes, heading marks, emphasis and link syntax. */
export function readableLine(line: string): string {
  return clip(readableText(line));
}

/**
 * `text` cut to MAX_EXCERPT so that the part from `from` on stays visible: when the change sits past the
 * cut, the excerpt starts at the sentence it falls in, after an ellipsis.
 */
function focusedText(text: string, from: number): string {
  if (from < MAX_EXCERPT - 30) return clip(text);
  let start = -1;
  for (let index = from - 1; index >= Math.max(0, from - 100); index -= 1) {
    const character = text[index]!;
    if (/[。！？]/.test(character) || (/[.!?]/.test(character) && (index + 1 >= text.length || text[index + 1] === " "))) {
      start = index + 1;
      break;
    }
  }
  if (start < 0) {
    start = Math.max(0, from - 40);
    const space = text.indexOf(" ", start);
    if (space >= 0 && space < from) start = space + 1;
  }
  return clip(`…${text.slice(start).trimStart()}`);
}

/** The nearest heading above line `from` that is not inside a code block; level-one headings count as none. */
function nearestHeading(lines: string[], from: number, bodyStart: number): string | undefined {
  let found: RegExpExecArray | null = null;
  let fence: string | null = null;
  const last = Math.min(from, lines.length - 1);
  for (let index = bodyStart; index <= last; index += 1) {
    const line = lines[index]!;
    const opening = FENCE.exec(line);
    // A backtick fence's info string cannot hold a backtick: "```code```" on one line is inline code.
    const marker = opening && !(opening[1]![0] === "`" && line.slice(opening[0].length).includes("`")) ? opening[1] : undefined;
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    const match = HEADING.exec(line);
    if (match) found = match;
  }
  // A level-one heading is usually the note's own title, which the sidebar already shows.
  if (!found || found[1]!.length === 1) return undefined;
  return clip(readableText(found[0])) || undefined;
}

/** For each frontmatter line, the top-level property it belongs to, in one pass (list items and folded values inherit). */
function propertyKeys(lines: string[], end: number): Array<string | undefined> {
  const keys: Array<string | undefined> = [];
  let key: string | undefined;
  for (let index = 1; index < end; index += 1) {
    const match = /^([^\s:#-][^:]*):/.exec(lines[index]!)?.[1]?.trim();
    if (match) key = match;
    keys[index] = key;
  }
  return keys;
}

function firstReadable(lines: string[], start: number, end: number): { index: number; text: string } | null {
  for (let index = start; index < end; index += 1) {
    const text = readableLine(lines[index]!);
    if (text) return { index, text };
  }
  return null;
}

interface LineChanges {
  /** Indexes into `after` of lines that are new. */
  added: number[];
  /** Indexes into `before` of lines that are gone. */
  removed: number[];
  /** For a new line that replaced an old one, the old line's index. */
  replaced: Map<number, number>;
}

/** The lines that differ between two ranges: common start and end trimmed, then a line diff of the middle. */
function changedLines(
  before: string[],
  beforeFrom: number,
  beforeTo: number,
  after: string[],
  afterFrom: number,
  afterTo: number
): LineChanges | null {
  const range = trimmedMiddle(before, beforeFrom, beforeTo, after, afterFrom, afterTo);
  if (!range) return null;
  const changes: LineChanges = { added: [], removed: [], replaced: new Map() };
  const parts = diffArrays(
    before.slice(range.beforeStart, range.beforeEnd),
    after.slice(range.afterStart, range.afterEnd),
    { maxEditLength: MAX_EDITS }
  );
  if (!parts) {
    // Too many edits for a line diff: a line is new when the other side has fewer copies of it, so
    // lines kept between deletions are not reported as added.
    const counts = new Map<string, number>();
    for (let index = range.beforeStart; index < range.beforeEnd; index += 1) {
      counts.set(before[index]!, (counts.get(before[index]!) ?? 0) + 1);
    }
    for (let index = range.afterStart; index < range.afterEnd; index += 1) {
      const left = counts.get(after[index]!) ?? 0;
      if (left > 0) counts.set(after[index]!, left - 1);
      else changes.added.push(index);
    }
    for (let index = range.beforeStart; index < range.beforeEnd; index += 1) {
      const left = counts.get(before[index]!) ?? 0;
      if (left > 0) {
        counts.set(before[index]!, left - 1);
        changes.removed.push(index);
      }
    }
    // Equal counts can hide a permutation. Skip blank lines so moving only whitespace stays blank.
    if (!changes.added.length && !changes.removed.length) {
      let old = range.beforeStart;
      for (let index = range.afterStart; index < range.afterEnd; index += 1) {
        if (!after[index]!.trim()) continue;
        while (old < range.beforeEnd && !before[old]!.trim()) old += 1;
        if (after[index] !== before[old++] && readableLine(after[index]!)) {
          changes.added.push(index);
          break;
        }
      }
    }
    return changes;
  }
  let beforeIndex = range.beforeStart;
  let afterIndex = range.afterStart;
  let lastRemoved: number[] = [];
  for (const part of parts) {
    const count = part.value.length;
    if (part.removed) {
      lastRemoved = [];
      for (let offset = 0; offset < count; offset += 1) {
        changes.removed.push(beforeIndex + offset);
        lastRemoved.push(beforeIndex + offset);
      }
      beforeIndex += count;
    } else if (part.added) {
      for (let offset = 0; offset < count; offset += 1) {
        changes.added.push(afterIndex + offset);
        const old = lastRemoved[offset];
        if (old !== undefined) changes.replaced.set(afterIndex + offset, old);
      }
      afterIndex += count;
      lastRemoved = [];
    } else {
      beforeIndex += count;
      afterIndex += count;
      lastRemoved = [];
    }
  }
  return changes;
}

/** Length of the common start and the common end of two strings (not overlapping). */
function commonEnds(a: string, b: string): { prefix: number; suffix: number } {
  const limit = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < limit && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < limit - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  return { prefix, suffix };
}

/**
 * What `newer` changed compared with `older`. Without `older` (the first version that was read) the
 * note's first readable line is used and the kind is `created`.
 */
export function changeExcerpt(older: string | undefined, newer: string): ChangeExcerpt {
  const after = splitLines(newer);
  const afterBody = frontmatterEnd(after);
  if (older === undefined) {
    const first = firstReadable(after, afterBody, after.length);
    return first
      ? { kind: "created", text: first.text, heading: nearestHeading(after, first.index - 1, afterBody) }
      : { kind: "blank", text: "" };
  }
  if (older === newer) return { kind: "unchanged", text: "" };
  const before = splitLines(older);
  const beforeBody = frontmatterEnd(before);

  // The body and the properties are compared on their own, so a property edit does not pull
  // unchanged body lines into the changed range.
  const body = changedLines(before, beforeBody, before.length, after, afterBody, after.length);
  if (body) {
    let formatted: ChangeExcerpt | null = null;
    for (const index of body.added) {
      const text = readableText(after[index]!);
      if (!text) continue;
      const old = body.replaced.get(index);
      const oldText = old === undefined ? "" : readableText(before[old]!);
      if (oldText === text) {
        if (old !== undefined && after[index]!.includes("![")) {
          const previous = attachmentTargets(before[old]!);
          const changed = attachmentTargets(after[index]!).find((path, i) => previous[i] !== undefined && previous[i] !== path);
          // Keep remote URLs and their query parameters out of the timeline.
          if (changed && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(changed)) {
            return { kind: "added", text: clip(changed), heading: nearestHeading(after, index - 1, afterBody) };
          }
        }
        // Same words, other marks: a ticked task, bold, a link.
        formatted ??= { kind: "formatted", text: clip(text), heading: nearestHeading(after, index - 1, afterBody) };
        continue;
      }
      const { prefix, suffix } = commonEnds(oldText, text);
      // A line that only lost words added nothing; it is reported below as a removal.
      if (oldText && prefix + suffix >= text.length) continue;
      return { kind: "added", text: focusedText(text, oldText ? prefix : 0), heading: nearestHeading(after, index - 1, afterBody) };
    }
    const reformatted = new Set<number>();
    for (const [index, old] of body.replaced) {
      if (readableText(after[index]!) === readableText(before[old]!)) reformatted.add(old);
    }
    for (const index of body.removed) {
      const text = readableText(before[index]!);
      if (!text || reformatted.has(index)) continue;
      const replacement = [...body.replaced].find(([, old]) => old === index)?.[0];
      const prefix = replacement === undefined ? 0 : commonEnds(text, readableText(after[replacement]!)).prefix;
      return { kind: "removed", text: focusedText(text, prefix), heading: nearestHeading(before, index - 1, beforeBody) };
    }
    if (formatted) return formatted;
  }
  const properties = changedLines(before, 0, beforeBody, after, 0, afterBody);
  if (properties) {
    const keys: string[] = [];
    const sides = [
      [after, propertyKeys(after, afterBody), properties.added],
      [before, propertyKeys(before, beforeBody), properties.removed]
    ] as const;
    for (const [lines, lineKeys, indexes] of sides) {
      for (const index of indexes) {
        if (index < 1 || /^(?:---|\.\.\.)\s*$/.test(lines[index]!)) continue;
        const key = lineKeys[index];
        if (key && !keys.includes(key)) keys.push(key);
      }
    }
    if (keys.length > 0) return { kind: "properties", text: keys.slice(0, 3).join(", ") };
  }
  return { kind: "blank", text: "" };
}

interface ChangedRange {
  beforeStart: number;
  beforeEnd: number;
  afterStart: number;
  afterEnd: number;
}

/** The changed middle of two line ranges after trimming their common start and end; null when they are equal. */
function trimmedMiddle(
  before: string[],
  beforeFrom: number,
  beforeTo: number,
  after: string[],
  afterFrom: number,
  afterTo: number
): ChangedRange | null {
  let beforeStart = beforeFrom;
  let afterStart = afterFrom;
  while (beforeStart < beforeTo && afterStart < afterTo && before[beforeStart] === after[afterStart]) {
    beforeStart += 1;
    afterStart += 1;
  }
  let beforeEnd = beforeTo;
  let afterEnd = afterTo;
  while (beforeEnd > beforeStart && afterEnd > afterStart && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }
  if (beforeStart === beforeEnd && afterStart === afterEnd) return null;
  return { beforeStart, beforeEnd, afterStart, afterEnd };
}
