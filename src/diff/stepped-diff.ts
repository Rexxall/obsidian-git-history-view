// Line and paragraph diffs that can be worked out in small steps, so a big rewritten note does not
// freeze the window. The parts are the same, in the same order, as the diff library gives.

/** Work that stops often enough for the caller to let the window breathe. */
export type Steps<T> = Generator<void, T, void>;

export interface DiffPart<T> {
  value: T;
  count: number;
  added: boolean;
  removed: boolean;
}

export interface LinePart extends DiffPart<string> {
  lines: string[];
}

export interface PatchHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

/** Long enough for an ordinary note to be done in one go, as before. */
const FIRST_SLICE_MS = 40;
const SLICE_MS = 16;

/** Do all the work now. */
export function finish<T>(steps: Steps<T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

export const nextTask = (): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, 0));

/**
 * Do the work a slice at a time. Whatever fits in the first slice is done before this returns.
 * Gives null, and does nothing more, once isCurrent says the result is no longer wanted.
 */
export async function runInSlices<T>(
  steps: Steps<T>,
  isCurrent: () => boolean,
  pause: () => Promise<void> = nextTask
): Promise<{ value: T } | null> {
  let end = performance.now() + FIRST_SLICE_MS;
  for (;;) {
    const step = steps.next();
    if (step.done) return { value: step.value };
    if (performance.now() < end) continue;
    await pause();
    if (!isCurrent()) return null;
    end = performance.now() + SLICE_MS;
  }
}

const NOWHERE = -2;
const CELLS_PER_STEP = 8000;

interface Run {
  count: number;
  added: boolean;
  removed: boolean;
}

/**
 * Myers' diff with the diff library's own choices between equally short results, on numbers instead
 * of text. Only one bit is kept for each place looked at; the path is walked again at the end.
 */
function* runSteps(oldIds: Int32Array, newIds: Int32Array): Steps<Run[]> {
  const oldLength = oldIds.length;
  const newLength = newIds.length;
  const offset = oldLength + newLength + 1;
  // Last matched old position on each diagonal (old position minus new position).
  const reached = new Int32Array(offset * 2 + 1).fill(NOWHERE);
  const cameByAdding: Uint32Array[] = [];
  const firstDiagonal: number[] = [];
  let lowest = -Infinity;
  let highest = Infinity;
  let endDiagonal: number | null = null;

  const follow = (oldPosition: number, diagonal: number): number => {
    let position = oldPosition;
    while (
      position + 1 < oldLength
      && position - diagonal + 1 < newLength
      && oldIds[position + 1] === newIds[position - diagonal + 1]
    ) position += 1;
    return position;
  };

  const extend = (edits: number): void => {
    const first = Math.max(lowest, -edits);
    const choices = new Uint32Array(((Math.min(highest, edits) - first) >> 6) + 1);
    cameByAdding.push(choices);
    firstDiagonal.push(first);
    for (let diagonal = first; diagonal <= Math.min(highest, edits); diagonal += 2) {
      const slot = diagonal + offset;
      const removeFrom = reached[slot - 1]!;
      const addTo = reached[slot + 1]!;
      reached[slot - 1] = NOWHERE;
      const newPosition = addTo - diagonal;
      const canAdd = addTo !== NOWHERE && newPosition >= 0 && newPosition < newLength;
      const canRemove = removeFrom !== NOWHERE && removeFrom + 1 < oldLength;
      if (!canAdd && !canRemove) {
        reached[slot] = NOWHERE;
        continue;
      }
      const adds = !canRemove || (canAdd && removeFrom < addTo);
      if (adds) {
        const index = (diagonal - first) >> 1;
        choices[index >> 5]! |= 1 << (index & 31);
      }
      const position = follow(adds ? addTo : removeFrom + 1, diagonal);
      const oldDone = position + 1 >= oldLength;
      const newDone = position - diagonal + 1 >= newLength;
      if (oldDone && newDone) {
        endDiagonal = diagonal;
        return;
      }
      reached[slot] = position;
      if (oldDone) highest = Math.min(highest, diagonal - 1);
      if (newDone) lowest = Math.max(lowest, diagonal + 1);
    }
  };

  const start = follow(-1, 0);
  if (start + 1 >= oldLength && start + 1 >= newLength) {
    return start >= 0 ? [{ count: start + 1, added: false, removed: false }] : [];
  }
  reached[offset] = start;
  let cells = 0;
  for (let edits = 1; endDiagonal === null; edits += 1) {
    extend(edits);
    cells += edits;
    if (cells > CELLS_PER_STEP) {
      cells = 0;
      yield;
    }
  }

  const edits: boolean[] = [];
  let diagonal: number = endDiagonal;
  for (let row = cameByAdding.length - 1; row >= 0; row -= 1) {
    const index = (diagonal - firstDiagonal[row]!) >> 1;
    const added = (cameByAdding[row]![index >> 5]! >>> (index & 31) & 1) === 1;
    edits.push(added);
    diagonal += added ? 1 : -1;
  }
  edits.reverse();

  const runs: Run[] = [];
  let position = start;
  if (start >= 0) runs.push({ count: start + 1, added: false, removed: false });
  diagonal = 0;
  for (const added of edits) {
    const last = runs[runs.length - 1];
    if (last && last.added === added && last.removed === !added) last.count += 1;
    else runs.push({ count: 1, added, removed: !added });
    diagonal += added ? -1 : 1;
    const before = added ? position : position + 1;
    position = follow(before, diagonal);
    if (position > before) runs.push({ count: position - before, added: false, removed: false });
  }
  return runs;
}

/** Same parts as the library's diffArrays, for items that are equal when their keys are. */
export function* arrayPartSteps<T>(before: readonly T[], after: readonly T[], key: (item: T) => string): Steps<Array<DiffPart<T[]>>> {
  const ids = new Map<string, number>();
  const idOf = (item: T): number => {
    const text = key(item);
    let id = ids.get(text);
    if (id === undefined) ids.set(text, id = ids.size);
    return id;
  };
  const runs = yield* runSteps(Int32Array.from(before, idOf), Int32Array.from(after, idOf));
  let oldPosition = 0;
  let newPosition = 0;
  return runs.map((run) => {
    const value = run.removed
      ? before.slice(oldPosition, oldPosition + run.count)
      : after.slice(newPosition, newPosition + run.count);
    if (!run.added) oldPosition += run.count;
    if (!run.removed) newPosition += run.count;
    return { value, ...run };
  });
}

/** Lines with their line break. */
const lineTokens = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+/g) ?? [];

/** Same parts as the library's diffLines. */
export function* linePartSteps(before: string, after: string, ignoreWhitespace = false): Steps<LinePart[]> {
  const parts = yield* arrayPartSteps(lineTokens(before), lineTokens(after), (line) => ignoreWhitespace ? line.trim() : line);
  return parts.map((part) => ({ ...part, value: part.value.join(""), lines: part.value }));
}

/** Same hunks as the library's structuredPatch. */
export function* patchHunkSteps(before: string, after: string, context: number): Steps<PatchHunk[]> {
  const parts = yield* linePartSteps(before, after);
  const hunks: PatchHunk[] = [];
  let hunk: PatchHunk | null = null;
  let oldLine = 1;
  let newLine = 1;
  parts.forEach((part, index) => {
    const { lines } = part;
    const { length } = lines;
    if (part.added || part.removed) {
      if (!hunk) {
        const previous = parts[index - 1];
        const lead = previous && context > 0 ? previous.lines.slice(-context) : [];
        hunk = { oldStart: oldLine - lead.length, oldLines: 0, newStart: newLine - lead.length, newLines: 0, lines: [] };
        hunks.push(hunk);
        addLines(hunk, " ", lead);
      }
      addLines(hunk, part.added ? "+" : "-", lines);
    } else if (hunk) {
      // Close changes share a hunk; the last part never joins, it has nothing after it.
      const joins = length <= context * 2 && index < parts.length - 1;
      addLines(hunk, " ", joins ? lines : lines.slice(0, context));
      if (!joins) hunk = null;
    }
    if (!part.added) oldLine += length;
    if (!part.removed) newLine += length;
  });
  return hunks;
}

function addLines(hunk: PatchHunk, sign: " " | "+" | "-", lines: string[]): void {
  for (const line of lines) {
    if (sign !== "+") hunk.oldLines += 1;
    if (sign !== "-") hunk.newLines += 1;
    if (line.endsWith("\n")) hunk.lines.push(sign + line.slice(0, -1));
    else hunk.lines.push(sign + line, "\\ No newline at end of file");
  }
}
