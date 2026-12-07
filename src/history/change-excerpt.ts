/**
 * One line that says what a version changed in this note: the first sentence it added, or the one it
 * removed, and the heading it sits under. Worked out from the two versions' text in a single pass that
 * trims the common start and end, so it stays cheap for long notes and needs no extra Git calls.
 */

export type ChangeExcerptKind = "added" | "removed" | "properties" | "created" | "blank";

export interface ChangeExcerpt {
  kind: ChangeExcerptKind;
  /** The sentence as a reader sees it: Markdown markers removed, spaces collapsed, at most MAX_EXCERPT characters. */
  text: string;
  /** The nearest heading above the change, without the # marks. */
  heading?: string | undefined;
}

const MAX_EXCERPT = 140;

/** Commit subjects that come from backup tools and say nothing about this note. */
export const AUTO_BACKUP_SUBJECT = /^(?:auto(?:matic)?[ -]?(?:backup|commit)|backup|vault backup|obsidian git backup|snapshot|sync|vault update|update notes?)\b/i;

export function isGenericSubject(subject: string): boolean {
  const trimmed = subject.trim();
  return trimmed.length === 0 || AUTO_BACKUP_SUBJECT.test(trimmed);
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

/** Strip the Markdown a reader does not see: list and quote markers, task boxes, heading marks, emphasis and link syntax. */
export function readableLine(line: string): string {
  let text = line.trim();
  const heading = HEADING.exec(text);
  if (heading) text = heading[2]!;
  text = text
    .replace(/^(?:>\s*)+/, "")
    .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^\[[ xX/-]\]\s+/, "")
    .replace(/!?\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/!?\[\[([^\]]+)\]\]/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|==|~~)(.+?)\1/g, "$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (/^(?:[-*_=]{3,}|`{3,}.*|~{3,}.*|\|?[\s:|-]+\|?)$/.test(text)) return "";
  return text.length > MAX_EXCERPT ? `${text.slice(0, MAX_EXCERPT - 1).trimEnd()}…` : text;
}

function nearestHeading(lines: string[], from: number, bodyStart: number): string | undefined {
  for (let index = Math.min(from, lines.length - 1); index >= bodyStart; index -= 1) {
    const match = HEADING.exec(lines[index]!);
    // A level-one heading is usually the note's own title, which the sidebar already shows.
    if (match) return match[1]!.length > 1 ? readableLine(lines[index]!) || undefined : undefined;
  }
  return undefined;
}

/** The top-level property a frontmatter line belongs to (list items and folded values look upward). */
function propertyKey(lines: string[], index: number): string | undefined {
  for (let cursor = index; cursor >= 1; cursor -= 1) {
    const key = /^([^\s:#-][^:]*):/.exec(lines[cursor]!)?.[1]?.trim();
    if (key) return key;
  }
  return undefined;
}

function firstReadable(lines: string[], start: number, end: number): { index: number; text: string } | null {
  for (let index = start; index < end; index += 1) {
    const text = readableLine(lines[index]!);
    if (text) return { index, text };
  }
  return null;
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
  const before = splitLines(older);
  const beforeBody = frontmatterEnd(before);

  // The body and the properties are compared on their own, so a property edit does not pull
  // unchanged body lines into the changed range.
  const body = trimmedMiddle(before, beforeBody, before.length, after, afterBody, after.length);
  if (body) {
    const added = firstReadable(after, body.afterStart, body.afterEnd);
    if (added) {
      return { kind: "added", text: added.text, heading: nearestHeading(after, added.index - 1, afterBody) };
    }
    const removed = firstReadable(before, body.beforeStart, body.beforeEnd);
    if (removed) {
      return { kind: "removed", text: removed.text, heading: nearestHeading(before, removed.index - 1, beforeBody) };
    }
  }
  const properties = trimmedMiddle(before, 0, beforeBody, after, 0, afterBody);
  if (properties) {
    const keys: string[] = [];
    const ranges = [
      [after, properties.afterStart, properties.afterEnd],
      [before, properties.beforeStart, properties.beforeEnd]
    ] as const;
    for (const [lines, start, end] of ranges) {
      for (let index = Math.max(1, start); index < end; index += 1) {
        if (/^(?:---|\.\.\.)\s*$/.test(lines[index]!)) continue;
        const key = propertyKey(lines, index);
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
