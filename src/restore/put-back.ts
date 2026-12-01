import { joinParagraphs, paragraphTokens } from "../diff/paragraphs";

export interface PutBackPlan {
  /** The paragraph, as it was in the last version that had it. */
  paragraph: string;
  /** The current note with that paragraph back in its old place. */
  targetContent: string;
  /** The neighbour that fixed the place, and on which side the paragraph goes. */
  anchor: { side: "after" | "before"; text: string };
}

export type PutBackResult =
  | { ok: true; plan: PutBackPlan }
  | { ok: false; reason: "not-found" | "still-present" | "no-place" };

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

/**
 * Put the paragraph holding `query` back where it was, without touching anything else. The place
 * is the paragraph it followed (or else preceded) in the last version that had it, found exactly
 * once in the current note. When neither neighbour can be found, nothing is guessed.
 */
export function planPutBack(lastVersion: string, current: string, query: string): PutBackResult {
  const needle = query.trim().toLocaleLowerCase();
  if (needle.length < 2) return { ok: false, reason: "not-found" };
  if (current.replace(FRONTMATTER, "").toLocaleLowerCase().includes(needle)) return { ok: false, reason: "still-present" };

  const frontmatter = lastVersion.match(FRONTMATTER)?.[0] ?? "";
  const past = paragraphTokens(lastVersion.slice(frontmatter.length));
  const index = past.findIndex((token) => token.toLocaleLowerCase().includes(needle));
  if (index < 0) return { ok: false, reason: "not-found" };
  const paragraph = past[index]!;

  const currentFrontmatter = current.match(FRONTMATTER)?.[0] ?? "";
  const now = paragraphTokens(current.slice(currentFrontmatter.length));
  const key = (token: string) => token.trim();
  const findOnce = (token: string): number => {
    if (!key(token)) return -1;
    const hits = now.flatMap((candidate, position) => (key(candidate) === key(token) ? [position] : []));
    return hits.length === 1 ? hits[0]! : -1;
  };
  const rebuild = (insertAt: number): string =>
    currentFrontmatter + joinParagraphs(now.slice(0, insertAt).join(""), paragraph, now.slice(insertAt).join(""), current);

  // The nearest neighbour above that is still there, then the nearest below.
  for (let k = index - 1; k >= 0; k--) {
    const at = findOnce(past[k]!);
    if (at >= 0) return { ok: true, plan: { paragraph, targetContent: rebuild(at + 1), anchor: { side: "after", text: key(past[k]!) } } };
    if (key(past[k]!)) break;
  }
  for (let k = index + 1; k < past.length; k++) {
    const at = findOnce(past[k]!);
    if (at >= 0) return { ok: true, plan: { paragraph, targetContent: rebuild(at), anchor: { side: "before", text: key(past[k]!) } } };
    if (key(past[k]!)) break;
  }
  // The note had only this paragraph, or the note is empty now: it can only go at the end.
  if (past.every((token, k) => k === index || !key(token)) || !now.some((token) => key(token))) {
    return { ok: true, plan: { paragraph, targetContent: rebuild(now.length), anchor: { side: "after", text: "" } } };
  }
  return { ok: false, reason: "no-place" };
}
