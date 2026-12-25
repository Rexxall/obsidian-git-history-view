export interface PutBackPlan {
  /** The block, as it was in the last version that had it. */
  paragraph: string;
  /** The current note with that block back in its old place. */
  targetContent: string;
  /** The neighbour that fixed the place, and on which side the block goes; empty text for an empty note. */
  anchor: { side: "after" | "before"; text: string };
}

export type PutBackResult =
  | { ok: true; plan: PutBackPlan }
  | { ok: false; reason: "not-found" | "still-present" | "no-place" | "partly-present" };

// Properties: an opening ---, any lines, and the first closing --- on a line of its own (an empty
// block is two --- lines). A later --- in the body is a horizontal rule, not the end of properties.
const FRONTMATTER = /^---\r?\n(?:[\s\S]*?\r?\n)??---(?:\r?\n|$)/;

interface Block {
  text: string;
  kind: "heading" | "list" | "code" | "paragraph" | "blank";
}

const ENDS_BLANK = /\n[ \t]*\r?\n$/;

/** Without a blank line between them, Markdown would read `next` as more of `block`. */
function runsOn(block: Block, next: Block): boolean {
  if (block.kind !== "paragraph" && block.kind !== "list") return false;
  if (next.kind === "paragraph") return true;
  // Only a list that starts at 1 can start right under a paragraph.
  return block.kind === "paragraph" && next.kind === "list" && /^\s*(?!1[.)])\d+[.)]/.test(next.text);
}

/**
 * The body as Markdown blocks, each with the blank lines after it, so joining them gives the text
 * back exactly: a heading is one block, a list item one block, a fenced code block one block (blank
 * lines inside it included), and other lines group into paragraphs at blank lines.
 */
export function markdownBlocks(text: string): Block[] {
  const lines = text.split(/(?<=\n)/);
  const blocks: Block[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const bare = line.replace(/\r?\n$/, "");
    const last = blocks.at(-1);
    if (fence) {
      last!.text += line;
      if (new RegExp(`^\\s{0,3}${fence[0]}{${fence.length},}\\s*$`).test(bare)) fence = null;
      continue;
    }
    if (bare.trim() === "") {
      if (last) last.text += line;
      else blocks.push({ text: line, kind: "blank" });
      continue;
    }
    const opening = /^\s{0,3}(`{3,}|~{3,})/.exec(bare)?.[1];
    const lastEndsBlank = !!last && /\n[ \t]*\r?\n$|^[ \t]*\r?\n$/.test(last.text);
    if (opening) {
      fence = opening;
      blocks.push({ text: line, kind: "code" });
    } else if (/^\s{0,3}#{1,6}(\s|$)/.test(bare)) {
      blocks.push({ text: line, kind: "heading" });
    } else if (/^\s*([-*+]|\d+[.)])\s/.test(bare)) {
      blocks.push({ text: line, kind: "list" });
    } else if (last && !lastEndsBlank && (last.kind === "paragraph" || (last.kind === "list" && /^\s+\S/.test(bare)))) {
      last.text += line;
    } else {
      blocks.push({ text: line, kind: "paragraph" });
    }
  }
  return blocks;
}

/**
 * Put the block holding `query` back where it was, without touching anything else. The place is
 * the block it followed (or else preceded) in the last version that had it, found exactly once in
 * the current note. When neither neighbour can be found, nothing is guessed.
 */
export function planPutBack(lastVersion: string, current: string, query: string): PutBackResult {
  const needle = query.trim().toLocaleLowerCase();
  if (needle.length < 2) return { ok: false, reason: "not-found" };
  const currentFrontmatter = current.match(FRONTMATTER)?.[0] ?? "";
  const currentBody = current.slice(currentFrontmatter.length);
  if (currentBody.toLocaleLowerCase().includes(needle)) return { ok: false, reason: "still-present" };

  const pastFrontmatter = lastVersion.match(FRONTMATTER)?.[0] ?? "";
  const past = markdownBlocks(lastVersion.slice(pastFrontmatter.length));
  const index = past.findIndex((block) => block.text.toLocaleLowerCase().includes(needle));
  if (index < 0) return { ok: false, reason: "not-found" };
  const block = past[index]!;
  const now = markdownBlocks(currentBody);

  // Compare blocks by their text without trailing space, keeping leading indentation (it means code).
  const key = (text: string) => text.replace(/\s+$/, "");
  const findOnce = (text: string): number => {
    if (!key(text)) return -1;
    const hits = now.flatMap((candidate, position) => (key(candidate.text) === key(text) ? [position] : []));
    return hits.length === 1 ? hits[0]! : -1;
  };
  // Part of the block still there, right where it would go: putting the whole block back would repeat it.
  const firstLine = (text: string) => text.split(/\r?\n/)[0]!.trim();
  const partlyThere = (position: number): boolean => {
    const neighbour = now[position];
    if (!neighbour) return false;
    const words = key(neighbour.text).trim();
    // Its words are inside the old block, or it is the same kind of block starting the same way
    // (a code block or list item that lost a line).
    return (words.length >= 2 && key(block.text).includes(words))
      || (neighbour.kind === block.kind && !!firstLine(block.text) && firstLine(neighbour.text) === firstLine(block.text));
  };

  const newline = current.includes("\r\n") ? "\r\n" : "\n";
  const rebuild = (insertAt: number): string => {
    let head = now.slice(0, insertAt).map((b) => b.text).join("");
    let piece = block.text.replace(/\r?\n/g, newline);
    const after = now.slice(insertAt).map((b) => b.text).join("");
    const previous = now[insertAt - 1];
    // A line without its line break (the end of the note) gets one before anything follows it.
    if (head && !head.endsWith("\n")) head += newline;
    if (previous && head && runsOn(previous, block) && !ENDS_BLANK.test(head)) head += newline;
    if (after) {
      // The last block of the old version may end without a line break, and says nothing about the gap
      // under it: list items stay together, anything else gets a blank line.
      const next = now[insertAt]!;
      if (!piece.endsWith("\n")) piece += newline;
      const wasLast = !past.slice(index + 1).some((candidate) => candidate.kind !== "blank");
      const apart = next.kind !== "blank" && (runsOn(block, next) || (wasLast && !(block.kind === "list" && next.kind === "list")));
      if (apart && !ENDS_BLANK.test(piece)) piece += newline;
    } else {
      // Last in the note: end the way the note ended (one line break, or none).
      piece = piece.replace(/(?:\r?\n[ \t]*)+$/, "") + (/\n$/.test(currentBody) ? newline : "");
    }
    // Properties ending at the very end of the file: the body starts on the next line.
    const front = currentFrontmatter && !/\n$/.test(currentFrontmatter) ? currentFrontmatter + newline : currentFrontmatter;
    return front + head + piece + after;
  };

  for (let k = index - 1; k >= 0; k--) {
    if (past[k]!.kind === "blank") continue;
    const at = findOnce(past[k]!.text);
    if (at >= 0) {
      if (partlyThere(at + 1)) return { ok: false, reason: "partly-present" };
      return { ok: true, plan: { paragraph: block.text, targetContent: rebuild(at + 1), anchor: { side: "after", text: key(past[k]!.text).trim() } } };
    }
    break;
  }
  for (let k = index + 1; k < past.length; k++) {
    if (past[k]!.kind === "blank") continue;
    const at = findOnce(past[k]!.text);
    if (at >= 0) {
      if (partlyThere(at - 1)) return { ok: false, reason: "partly-present" };
      return { ok: true, plan: { paragraph: block.text, targetContent: rebuild(at), anchor: { side: "before", text: key(past[k]!.text).trim() } } };
    }
    break;
  }
  // Only into an empty note: with other text there and no neighbour to go by, the place is unknown.
  if (!currentBody.trim()) {
    return { ok: true, plan: { paragraph: block.text, targetContent: rebuild(now.length), anchor: { side: "after", text: "" } } };
  }
  return { ok: false, reason: "no-place" };
}
