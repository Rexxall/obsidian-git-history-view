import { diffArrays, diffLines, structuredPatch } from "diff";
import { describe, expect, it, vi } from "vitest";
import { arrayPartSteps, finish, linePartSteps, patchHunkSteps, runInSlices, type Steps } from "../src/diff/stepped-diff";

function randomSource(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % limit;
  };
}

/** Pairs of notes with few and many repeated lines, blank lines, mixed line breaks and no final line break. */
function randomPair(random: (limit: number) => number): [string, string] {
  const words = 2 + random(random(2) ? 4 : 60);
  const line = (): string => (random(4) === 0 ? "" : `${random(6) ? "" : " "}line ${random(words)}${random(8) ? "" : " "}`)
    + (random(12) ? "\n" : "\r\n");
  const before = Array.from({ length: random(40) }, line);
  const after = random(3)
    ? before.flatMap((item) => random(4) ? [item] : random(2) ? [] : [line(), ...(random(2) ? [item] : [])])
    : Array.from({ length: random(40) }, line);
  const end = (text: string): string => random(3) ? text : text.replace(/\r?\n$/, "");
  return [end(before.join("")), end(after.join(""))];
}

const plain = (parts: Array<{ value: unknown; count: number; added: boolean; removed: boolean }>) =>
  parts.map(({ value, count, added, removed }) => ({ value, count, added, removed }));

describe("stepped diff", () => {
  it("gives the same parts and hunks as the diff library", () => {
    const random = randomSource(7);
    for (let round = 0; round < 4000; round += 1) {
      const [before, after] = randomPair(random);
      for (const ignoreWhitespace of [false, true]) {
        expect(plain(finish(linePartSteps(before, after, ignoreWhitespace)))).toEqual(plain(diffLines(before, after, { ignoreWhitespace })));
      }
      const oldItems = before.split("\n");
      const newItems = after.split("\n");
      expect(plain(finish(arrayPartSteps(oldItems, newItems, (item) => item.trim()))))
        .toEqual(plain(diffArrays(oldItems, newItems, { comparator: (a, b) => a.trim() === b.trim() })));
      for (const context of [0, 1, 3, 1000]) {
        expect(finish(patchHunkSteps(before, after, context))).toEqual(structuredPatch("a", "b", before, after, "", "", { context }).hunks);
      }
    }
  }, 60_000);

  it("finishes small work before returning, and never pauses for it", async () => {
    const pause = vi.fn(async () => {});
    let done = false;
    const small = function* (): Steps<string> { yield; done = true; return "ok"; };
    const result = runInSlices(small(), () => true, pause);
    expect(done).toBe(true);
    expect(await result).toEqual({ value: "ok" });
    expect(pause).not.toHaveBeenCalled();
  });

  it("pauses during long work and stops when the result is no longer wanted", async () => {
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    let steps = 0;
    const endless = function* (): Steps<void> { for (;;) { steps += 1; clock += 10; yield; } };
    let pauses = 0;
    const result = await runInSlices(endless(), () => pauses < 3, async () => { pauses += 1; });
    now.mockRestore();
    expect(result).toBeNull();
    expect(pauses).toBe(3);
    // 40 ms, then two slices of up to 20 ms.
    expect(steps).toBe(8);
  });
});
