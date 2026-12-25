// An empty properties block is two --- lines; a later --- in the body is a horizontal rule.
const FRONTMATTER_PATTERN = /^---\r?\n(?:[\s\S]*?\r?\n)??---(?:\r?\n|$)/;

export type HistoricalContentScope = "body" | "properties";

export interface HistoricalContentMatch {
  snippet: string;
  scope: HistoricalContentScope;
}

export type ContentPresenceState = "present" | "absent" | "unknown";

export interface ContentLifecycleVersion {
  key: string;
  state: ContentPresenceState;
  /**
   * The version it was made from: null for the first one. Its key may be missing from the list
   * (a merge). Left out, the version before it in the list is meant.
   */
  base?: { key?: string; state: ContentPresenceState } | null | undefined;
}

export interface ContentPresenceSpan {
  firstKey: string;
  lastKey: string;
  introducedAfterKey: string | undefined;
  removedByKey: string | undefined;
  uncertainStart: boolean;
  uncertainEnd: boolean;
}

export interface ContentLifecycle {
  spans: ContentPresenceSpan[];
  firstAppearanceKey: string | undefined;
  lastPresenceKey: string | undefined;
  /** The version that deleted what is gone now; undefined when that is not certain. */
  removedByKey: string | undefined;
  /** Gone, yet no version deleted it: it was left out when branches were merged. */
  lostInMerge: boolean;
  currentPresent: boolean;
  confirmedReappearances: number;
  unknownVersions: number;
}

export function searchableMarkdownBody(content: string): string {
  return content.replace(FRONTMATTER_PATTERN, "");
}

function sourceSnippet(
  source: string,
  query: string,
  contextCharacters = 84
): string | null {
  const normalizedQuery = query.trim();
  if (normalizedQuery.length < 2) return null;
  const index = source.toLocaleLowerCase().indexOf(normalizedQuery.toLocaleLowerCase());
  if (index < 0) return null;

  const start = Math.max(0, index - contextCharacters);
  const end = Math.min(source.length, index + normalizedQuery.length + contextCharacters);
  const before = start > 0 ? "…" : "";
  const after = end < source.length ? "…" : "";
  const excerpt = source.slice(start, end).replace(/\s+/g, " ").trim();
  return `${before}${excerpt}${after}`;
}

export function historicalContentMatch(
  content: string,
  query: string,
  contextCharacters = 84
): HistoricalContentMatch | null {
  const bodySnippet = sourceSnippet(searchableMarkdownBody(content), query, contextCharacters);
  if (bodySnippet) return { snippet: bodySnippet, scope: "body" };

  const frontmatter = content.match(FRONTMATTER_PATTERN)?.[0] ?? "";
  const propertySnippet = sourceSnippet(frontmatter, query, contextCharacters);
  return propertySnippet ? { snippet: propertySnippet, scope: "properties" } : null;
}

export function historicalContentSnippet(
  content: string,
  query: string,
  contextCharacters = 84
): string | null {
  return historicalContentMatch(content, query, contextCharacters)?.snippet ?? null;
}

/**
 * Follows a sentence through the versions, given oldest first with the current text last. Who added or
 * deleted it is read from the version each one was made from, not from the one before it by date: with
 * two devices those are often on different branches.
 */
export function buildContentLifecycle(
  versions: ContentLifecycleVersion[]
): ContentLifecycle {
  const spans: ContentPresenceSpan[] = [];
  const spanOf = new Map<string, ContentPresenceSpan>();
  const byKey = new Map(versions.map((version, index) => [version.key, { version, index }]));
  const baseOf = (index: number): { key?: string; state: ContentPresenceState } | null => {
    const version = versions[index]!;
    return version.base === undefined ? versions[index - 1] ?? null : version.base;
  };
  const hadItBefore = (index: number): boolean => {
    // The current text comes from everything in the list.
    if (index === versions.length - 1) return spans.length > 0;
    const seen = new Set<string>();
    for (let base = baseOf(index); base; ) {
      if (base.state === "present") return true;
      if (!base.key || seen.has(base.key)) return false;
      seen.add(base.key);
      const listed = byKey.get(base.key);
      if (!listed) return false;
      base = baseOf(listed.index);
    }
    return false;
  };

  let newestSpan: ContentPresenceSpan | undefined;
  let removal: { key: string; lastKey: string } | undefined;
  let confirmedReappearances = 0;
  versions.forEach((version, index) => {
    const base = baseOf(index);
    // A merge that had it got it from a listed version: the newest one that has it stands for it.
    const from = base?.state === "present" ? (base.key ? spanOf.get(base.key) : undefined) ?? newestSpan : undefined;
    if (version.state === "present") {
      let span = from;
      if (span) {
        span.lastKey = version.key;
      } else {
        if (base?.state === "absent" && hadItBefore(index)) confirmedReappearances += 1;
        span = {
          firstKey: version.key,
          lastKey: version.key,
          introducedAfterKey: base?.state === "absent" ? base.key : undefined,
          removedByKey: undefined,
          uncertainStart: base?.state === "unknown",
          uncertainEnd: false
        };
        spans.push(span);
      }
      // Added again, or still there in a merge, after the deletion seen last: that one was not the end of it.
      if (!from || !base?.key || !byKey.has(base.key)) removal = undefined;
      spanOf.set(version.key, span);
      newestSpan = span;
    } else if (from) {
      if (version.state === "unknown") {
        from.uncertainEnd = true;
      } else {
        from.removedByKey = version.key;
        removal = { key: version.key, lastKey: base?.key ?? from.lastKey };
      }
    }
  });

  const currentPresent = versions.at(-1)?.state === "present";
  const unknownVersions = versions.filter((version) => version.state === "unknown").length;
  const allKnown = unknownVersions === 0 && versions.every((version) => version.base?.state !== "unknown");
  if (currentPresent) removal = undefined;
  return {
    spans,
    firstAppearanceKey: spans[0]?.firstKey,
    lastPresenceKey: removal?.lastKey ?? newestSpan?.lastKey,
    removedByKey: removal?.key,
    lostInMerge: !currentPresent && spans.length > 0 && !removal && allKnown,
    currentPresent,
    confirmedReappearances,
    unknownVersions
  };
}
