import { describe, expect, it } from "vitest";
import { extractMarkdownBlocks, findBestMatchingBlock } from "../src/history/markdown-blocks";
import { annotationBlockAnchor, locateReviewAnnotation } from "../src/annotations/review-annotations";
import type { ReviewAnnotation } from "../src/annotations/types";

const pick = (note: string, text: string, nth = 0) => extractMarkdownBlocks(note).filter((block) => block.content.includes(text))[nth]!;

describe("which old paragraph is this one", () => {
  it("takes the paragraph with the same link, not the first with the same words", () => {
    const note = "# A\n\n[same words](a.md)\n\n# B\n\n[same words](b.md)\n";
    const match = findBestMatchingBlock(pick(note, "b.md"), note)!;
    expect(match.block.content).toBe("[same words](b.md)");
    expect(match.score).toBe(1);
  });

  it("does not call two different code blocks the same", () => {
    const now = "# Setup\n\n```sh\nnpm install\n```\n";
    const old = "# Other\n\n```sh\nrm cache folder\n```\n\n# Setup\n\n```sh\nnpm install --force\n```\n";
    const match = findBestMatchingBlock(pick(now, "npm"), old)!;
    expect(match.block.content).toContain("--force");
    expect(match.score).toBeLessThan(1);
  });

  it("still offers the only paragraph in the same place, as a weak match, when it was rewritten", () => {
    const now = "# Status\n\nPending\n";
    const match = findBestMatchingBlock(pick(now, "Pending"), "# Status\n\nApproved\n")!;
    expect(match.block.content).toBe("Approved");
    expect(match.score).toBeLessThan(0.2);
    expect(findBestMatchingBlock(extractMarkdownBlocks("Pending")[0]!, "Approved")).toBeNull();
  });

  it("takes the one under the same heading when the text repeats", () => {
    const note = "# A\n\nTODO\n\n# B\n\nTODO\n";
    expect(findBestMatchingBlock(pick(note, "TODO", 1), note)!.block.startLine).toBe(6);
    expect(findBestMatchingBlock(pick(note, "TODO", 0), note)!.block.startLine).toBe(2);
  });

  it.each([
    ["a different link", "See [guide](new.md).", "See [guide](old.md)."],
    ["other emphasis", "A **bold** claim.", "A bold claim."],
    ["a changed operator", "```\na + b\n```", "```\na - b\n```"],
    ["a ticked box", "- [x] send it", "- [ ] send it"]
  ])("gives 100% only to the very same text: %s", (_name, now, old) => {
    const match = findBestMatchingBlock(extractMarkdownBlocks(now)[0]!, old)!;
    expect(match.block.content).toBe(old);
    expect(match.score).toBeLessThan(1);
    expect(Math.round(match.score * 100)).toBeLessThan(100);
    expect(findBestMatchingBlock(extractMarkdownBlocks(now)[0]!, now.replace(/\n/g, "\r\n"))!.score).toBe(1);
  });

  it("does not guess between two equally similar paragraphs", () => {
    const now = extractMarkdownBlocks("[plan](c.md)")[0]!;
    expect(findBestMatchingBlock(now, "[plan](a.md)\n\n[plan](b.md)\n")).toBeNull();
  });

  it("does not match a rule or symbols to some other text", () => {
    expect(findBestMatchingBlock(extractMarkdownBlocks("Text\n\n***\n").at(-1)!, "# A\n\n+++\n")).toBeNull();
  });

  it("keeps a review note on its own paragraph when the text repeats", () => {
    const note = "# A\n\nTODO\n\n# B\n\nTODO\n";
    const annotation = { target: "block", block: annotationBlockAnchor(pick(note, "TODO", 1)) } as unknown as ReviewAnnotation;
    expect(locateReviewAnnotation(annotation, `New first line\n\n${note}`).currentBlock?.startLine).toBe(8);
  });
});
