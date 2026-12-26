import { arrayPartSteps, finish, type Steps } from "./stepped-diff";
import {
  extractMarkdownBlocks,
  type MarkdownBlock
} from "../history/markdown-blocks";

export type RenderedDiffKind = "unchanged" | "added" | "removed" | "changed";

export interface RenderedDiffSection {
  kind: RenderedDiffKind;
  before: MarkdownBlock[];
  after: MarkdownBlock[];
}

export interface RenderedDiffOptions {
  ignoreWhitespace?: boolean;
  ignoreFrontmatter?: boolean;
}

function normalizedBlock(block: MarkdownBlock, ignoreWhitespace: boolean): string {
  const content = block.content.replace(/\r\n/g, "\n");
  return ignoreWhitespace ? content.replace(/\s+/g, " ").trim() : content;
}

export function stripFrontmatter(content: string): string {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") return content;
  const closingIndex = lines.slice(1).findIndex((line) => line.trim() === "---");
  if (closingIndex < 0) return content;
  const body = lines.slice(closingIndex + 2);
  while (body[0]?.trim() === "") body.shift();
  return body.join(newline);
}

export function buildRenderedDiff(
  before: string,
  after: string,
  options: RenderedDiffOptions = {}
): RenderedDiffSection[] {
  return finish(renderedDiffSteps(before, after, options));
}

export function* renderedDiffSteps(
  before: string,
  after: string,
  options: RenderedDiffOptions = {}
): Steps<RenderedDiffSection[]> {
  const ignoreWhitespace = options.ignoreWhitespace ?? false;
  const beforeBlocks = extractMarkdownBlocks(before)
    .filter((block) => !options.ignoreFrontmatter || block.kind !== "frontmatter");
  const afterBlocks = extractMarkdownBlocks(after)
    .filter((block) => !options.ignoreFrontmatter || block.kind !== "frontmatter");
  const changes = yield* arrayPartSteps(beforeBlocks, afterBlocks, (block) => normalizedBlock(block, ignoreWhitespace));
  const sections: RenderedDiffSection[] = [];

  for (let index = 0; index < changes.length; index += 1) {
    const current = changes[index]!;
    const next = changes[index + 1];
    if (current.removed && next?.added) {
      sections.push({ kind: "changed", before: current.value, after: next.value });
      index += 1;
      continue;
    }
    if (current.added && next?.removed) {
      sections.push({ kind: "changed", before: next.value, after: current.value });
      index += 1;
      continue;
    }
    if (current.added) {
      sections.push({ kind: "added", before: [], after: current.value });
    } else if (current.removed) {
      sections.push({ kind: "removed", before: current.value, after: [] });
    } else {
      sections.push({ kind: "unchanged", before: current.value, after: current.value });
    }
  }

  return sections;
}

/** Blocks put through the Markdown renderer at once; it cannot pause part way. */
const BLOCKS_PER_PIECE = 100;

/**
 * Splits a long run of blocks where the next one starts afresh, so the pieces read as the whole does.
 * A run with something that reaches across blank lines (footnotes, link definitions, comments, math,
 * HTML) stays whole.
 */
export function readerPieces(blocks: MarkdownBlock[]): MarkdownBlock[][] {
  if (blocks.length <= BLOCKS_PER_PIECE) return [blocks];
  if (blocks.some((block) => /^\s*(?:<|\[[^\]]+\]:)|%%|\$\$/m.test(block.content))) return [blocks];
  const pieces: MarkdownBlock[][] = [[]];
  for (const block of blocks) {
    const startsAfresh = block.kind !== "list" && block.kind !== "frontmatter" && /^\S/.test(block.content);
    if (pieces.at(-1)!.length >= BLOCKS_PER_PIECE && startsAfresh) pieces.push([]);
    pieces.at(-1)!.push(block);
  }
  return pieces;
}
