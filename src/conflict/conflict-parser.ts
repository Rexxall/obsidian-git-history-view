import { tr } from "../i18n";
export type ConflictChoice = "ancestor" | "ours" | "theirs" | "both";

export interface ConflictHunk {
  id: number;
  label: string;
  ours: string;
  ancestor: string;
  theirs: string;
  raw: string;
}

export type ConflictSegment =
  | { type: "text"; content: string }
  | { type: "conflict"; hunk: ConflictHunk };

export interface ParsedConflictDocument {
  segments: ConflictSegment[];
  hunks: ConflictHunk[];
  /** The markers cannot be told from the note's own text; nothing is split and no block is offered. */
  unreadable: boolean;
}

/** The versions Git keeps for a conflicted file, used to tell its markers from the note's text. */
export interface ConflictSides {
  ours: string;
  ancestor: string;
  theirs: string;
}

const START = /^<<<<<<<(?: |\r?\n|$)/;
const ANCESTOR = /^\|\|\|\|\|\|\|(?: |\r?\n|$)/;
const DIVIDER = /^=======(?:\r?\n|$)/;
const END = /^>>>>>>>(?: |\r?\n|$)/;
const MAX_READINGS = 400;

/** The part is a run of whole lines of the version. Git adds a line break when the version ends without one. */
function isPartOf(part: string, version: string): boolean {
  const normalize = (text: string): string => text.replace(/\r\n/g, "\n");
  return `\n${normalize(version)}\n`.includes(`\n${normalize(part)}`);
}

/**
 * Splits a conflicted note at Git's markers. A Markdown title underlined with `=======` or a quoted
 * marker looks the same as a marker, so when there is more than one way to read a block, the one whose
 * sides are really in Git's versions is taken. If that does not settle it, the note is `unreadable`.
 */
export function parseConflictDocument(content: string, sides?: ConflictSides): ParsedConflictDocument {
  const lines = content.split(/(?<=\n)/).filter((line) => line !== "");
  const unreadable: ParsedConflictDocument = {
    segments: content ? [{ type: "text", content }] : [],
    hunks: [],
    unreadable: true
  };
  const segments: ConflictSegment[] = [];
  const hunks: ConflictHunk[] = [];
  let textBuffer: string[] = [];
  let index = 0;

  const flushText = () => {
    if (textBuffer.length === 0) return;
    segments.push({ type: "text", content: textBuffer.join("") });
    textBuffer = [];
  };

  while (index < lines.length) {
    const line = lines[index]!;
    if (!START.test(line)) {
      textBuffer.push(line);
      index += 1;
      continue;
    }

    const start = index;
    let limit = start + 1;
    while (limit < lines.length && !START.test(lines[limit]!)) limit += 1;
    const positions = (marker: RegExp): number[] =>
      lines.slice(start + 1, limit).flatMap((text, offset) => (marker.test(text) ? [start + 1 + offset] : []));
    const ancestors = positions(ANCESTOR);
    const dividers = positions(DIVIDER);
    const ends = positions(END);
    // Git's own markers are in neither version. A block that is there whole is an example someone wrote.
    const isText = sides && ends.some((end) => {
      const block = lines.slice(start, end + 1).join("");
      return isPartOf(block, sides.ours) || isPartOf(block, sides.theirs);
    });
    if (isText) {
      textBuffer.push(line);
      index += 1;
      continue;
    }
    const readings: Array<{ hunk: ConflictHunk; next: number }> = [];
    if ((ancestors.length + 1) * dividers.length * ends.length > MAX_READINGS) return unreadable;
    const text = (from: number, to: number): string => lines.slice(from, to).join("");
    for (const end of ends) for (const divider of dividers) {
      if (divider > end) continue;
      for (const ancestor of [undefined, ...ancestors.filter((position) => position < divider)]) {
        readings.push({
          next: end + 1,
          hunk: {
            id: hunks.length + 1,
            label: line.replace(/^<<<<<<<\s*/, "").trim() || tr("本地", "Local"),
            ours: text(start + 1, ancestor ?? divider),
            ancestor: ancestor === undefined ? "" : text(ancestor + 1, divider),
            theirs: text(divider + 1, end),
            raw: text(start, end + 1)
          }
        });
      }
    }
    let fitting = readings.length > 1 && sides
      ? readings.filter(({ hunk }) => isPartOf(hunk.ours, sides.ours) && isPartOf(hunk.theirs, sides.theirs) && isPartOf(hunk.ancestor, sides.ancestor))
      : readings;
    // A reading cut short at a quoted end marker fits too; the longest one that fits holds the whole side.
    const last = Math.max(...fitting.map(({ next }) => next));
    fitting = fitting.filter(({ next }) => next === last);
    // Edited by hand since: a lone labelled ancestor marker still leaves a single sensible reading.
    const plain = ancestors.length === 1 && dividers.length === 1 && ends.length === 1
      && /^\|{7} [^|]+$/.test(lines[ancestors[0]!]!) ? readings.at(-1) : undefined;
    const reading = fitting.length === 1 ? fitting[0] : plain;
    if (!reading) return unreadable;

    flushText();
    hunks.push(reading.hunk);
    segments.push({ type: "conflict", hunk: reading.hunk });
    index = reading.next;
  }
  flushText();
  return { segments, hunks, unreadable: false };
}

function ensureSeparated(left: string, right: string): string {
  if (!left || !right) return `${left}${right}`;
  return `${left}${/\r?\n$/.test(left) ? "" : "\n"}${right}`;
}

export function buildResolvedConflict(
  document: ParsedConflictDocument,
  choices: ReadonlyMap<number, ConflictChoice>
): string {
  return document.segments.map((segment) => {
    if (segment.type === "text") return segment.content;
    const choice = choices.get(segment.hunk.id);
    if (choice === "ancestor") return segment.hunk.ancestor;
    if (choice === "ours") return segment.hunk.ours;
    if (choice === "theirs") return segment.hunk.theirs;
    if (choice === "both") return ensureSeparated(segment.hunk.ours, segment.hunk.theirs);
    return segment.hunk.raw;
  }).join("");
}
