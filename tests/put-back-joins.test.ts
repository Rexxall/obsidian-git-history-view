import { describe, expect, it } from "vitest";
import { insertAfterMarkdownBlock, findBlockAtLines } from "../src/history/markdown-blocks";
import { markdownBlocks, planPutBack } from "../src/restore/put-back";

const put = (last: string, current: string, query: string): string => {
  const result = planPutBack(last, current, query);
  if (!result.ok) throw new Error(result.reason);
  return result.plan.targetContent;
};

describe("a block put back stays apart from what follows it", () => {
  it.each([
    ["paragraph, the note has a last line break", "First.\n\nLost end.", "First.\n\nWritten later.\n", "First.\n\nLost end.\n\nWritten later.\n"],
    ["paragraph, the note has none", "First.\n\nLost end.", "First.\n\nWritten later.", "First.\n\nLost end.\n\nWritten later."],
    ["paragraph with one line break at the end of the old note", "First.\n\nLost end.\n", "First.\n\nWritten later.", "First.\n\nLost end.\n\nWritten later."],
    ["before a heading", "First.\n\nLost end.", "First.\n\n# Later\n\nText", "First.\n\nLost end.\n\n# Later\n\nText"],
    ["before a rule, which would turn it into a heading", "First.\n\nLost end.\n", "First.\n\n---\n", "First.\n\nLost end.\n\n---\n"],
    ["before a code block", "First.\n\nLost end.", "First.\n\n```js\na()\n```\n", "First.\n\nLost end.\n\n```js\na()\n```\n"],
    ["before a list", "First.\n\nLost end.", "First.\n\n- one\n", "First.\n\nLost end.\n\n- one\n"],
    ["list item before a list item", "- one\n- lost item", "- one\n- three", "- one\n- lost item\n- three"],
    ["list item before a list item, old note ended with a line break", "- one\n- lost item\n", "- one\n- three", "- one\n- lost item\n- three"],
    ["list item before a paragraph", "- one\n- lost item", "- one\n\nText after.\n", "- one\n\n- lost item\n\nText after.\n"],
    ["code block before a paragraph", "First.\n\n```js\nlost()\n```", "First.\n\nWritten later.\n", "First.\n\n```js\nlost()\n```\n\nWritten later.\n"],
    ["heading before a paragraph", "First.\n\n## Lost heading", "First.\n\nWritten later.\n", "First.\n\n## Lost heading\n\nWritten later.\n"],
    ["paragraph after a list", "- one\n\nLost end.", "- one\n- two\n", "- one\n\nLost end.\n\n- two\n"]
  ])("%s", (_name, last, current, expected) => {
    const query = /lost[^\n]*/i.exec(last)![0].slice(0, 8);
    expect(put(last, current, query)).toBe(expected);
    const windows = (text: string): string => text.replace(/\n/g, "\r\n");
    expect(put(windows(last), windows(current), query)).toBe(windows(expected));
    // A note whose line endings changed since keeps the ones it has now.
    expect(put(last, windows(current), query)).toBe(windows(expected));
    expect(put(windows(last), current, query)).toBe(expected);
  });

  it("keeps every block whole for each pair of neighbours, line ending and note ending", () => {
    const samples = ["Plain words.", "# Title", "- item", "1. first", "3. third", "```js\ncode()\n```", "---", "> quote"];
    const lost = ["Lost words.", "## Lost title", "- lost item", "3. lost third", "```js\nlost()\n```"];
    const failures: string[] = [];
    const shape = (text: string): string[] => markdownBlocks(text).map((block) => block.text.trim());
    for (const eol of ["\n", "\r\n"]) for (const before of samples) for (const gone of lost) for (const after of samples) {
      if (before === after) continue;
      for (const oldEnd of ["", "\n", "\n\n"]) for (const nowEnd of ["", "\n"]) {
        const last = `${before}\n\n${gone}${oldEnd}`.replace(/\n/g, eol);
        const current = `${before}\n\n${after}${nowEnd}`.replace(/\n/g, eol);
        const result = planPutBack(last, current, gone.includes("lost()") ? "lost()" : gone.slice(-9));
        if (!result.ok) continue;
        const target = result.plan.targetContent;
        const want = [before, gone, after].map((text) => text.replace(/\n/g, eol));
        if (JSON.stringify(shape(target)) !== JSON.stringify(want)) failures.push(JSON.stringify(target));
        if (eol === "\r\n" && /[^\r]\n/.test(target)) failures.push(`mixed endings ${JSON.stringify(target)}`);
        if (/\n$/.test(target) !== (nowEnd !== "")) failures.push(`note ending ${JSON.stringify(target)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("keeps the gap a block had when it was not the last one", () => {
    expect(put("A.\n\nLost text.\n\n\nB.\n", "A.\n\nB.\n", "Lost text")).toBe("A.\n\nLost text.\n\n\nB.\n");
    expect(put("# A\nLost text.\n# B\n", "# A\n# B\n", "Lost text")).toBe("# A\nLost text.\n# B\n");
  });

  it("does not join an old paragraph inserted after a code block to the line below it", () => {
    const note = "```js\na()\n```\nText right below.\n";
    expect(insertAfterMarkdownBlock(note, findBlockAtLines(note, 0, 0)!, "Old paragraph."))
      .toBe("```js\na()\n```\n\nOld paragraph.\n\nText right below.\n");
    const spaced = "One.\n\nTwo.\n";
    expect(insertAfterMarkdownBlock(spaced, findBlockAtLines(spaced, 0, 0)!, "Old.")).toBe("One.\n\nOld.\n\nTwo.\n");
  });
});
