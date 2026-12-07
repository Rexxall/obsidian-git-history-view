import { describe, expect, it } from "vitest";
import { changeExcerpt, isGenericSubject, readableLine } from "../src/history/change-excerpt";

describe("changeExcerpt", () => {
  it("shows the sentence a version added, under its heading", () => {
    const older = "# Reading\n\n## Chapter 2\n\n- First note.\n";
    const newer = "# Reading\n\n## Chapter 2\n\n- First note.\n- Keep the word mono no aware.\n";
    expect(changeExcerpt(older, newer)).toEqual({ kind: "added", text: "Keep the word mono no aware.", heading: "Chapter 2" });
  });

  it("shows the removed sentence when nothing readable was added", () => {
    const older = "Intro.\n\nThe best plans leave one afternoon empty.\n\nEnding.\n";
    const newer = "Intro.\n\nEnding.\n";
    expect(changeExcerpt(older, newer)).toEqual({ kind: "removed", text: "The best plans leave one afternoon empty.", heading: undefined });
  });

  it("prefers the new wording when a line was rewritten", () => {
    expect(changeExcerpt("a\nold line\nz\n", "a\nnew line\nz\n").text).toBe("new line");
  });

  it("works on Chinese and Japanese text and keeps it whole", () => {
    const older = "# 读书笔记\n\n- 今天读了《雪国》。\n";
    const newer = "# 读书笔记\n\n- 今天读了《雪国》。\n- 把“物哀”这个词单独记下来。\n";
    expect(changeExcerpt(older, newer)).toMatchObject({ kind: "added", text: "把“物哀”这个词单独记下来。", heading: "读书笔记" });
  });

  it("names the properties when only the frontmatter changed", () => {
    const older = "---\ntags: [a]\nstatus: draft\n---\nBody\n";
    const newer = "---\ntags: [a, b]\nstatus: draft\n---\nBody\n";
    expect(changeExcerpt(older, newer)).toEqual({ kind: "properties", text: "tags" });
  });

  it("finds the property of a changed list item", () => {
    const older = "---\ntags:\n  - a\n---\nBody\n";
    const newer = "---\ntags:\n  - a\n  - b\n---\nBody\n";
    expect(changeExcerpt(older, newer)).toEqual({ kind: "properties", text: "tags" });
  });

  it("does not treat a frontmatter line as the added sentence", () => {
    const older = "---\nupdated: 1\n---\nBody\n";
    const newer = "---\nupdated: 2\n---\nBody\nMore body.\n";
    expect(changeExcerpt(older, newer)).toMatchObject({ kind: "added", text: "More body." });
  });

  it("says blank when only blank lines or line endings changed", () => {
    expect(changeExcerpt("a\n\nb\n", "a\n\n\nb\n").kind).toBe("blank");
    expect(changeExcerpt("a\nb\n", "a\r\nb\r\n").kind).toBe("blank");
  });

  it("uses the first readable line for the first version read", () => {
    expect(changeExcerpt(undefined, "---\ntags: [x]\n---\n\n# Weekend essay\n\nI used to plan.\n")).toEqual({ kind: "created", text: "Weekend essay", heading: undefined });
  });

  it("skips fences, rules and table separators", () => {
    expect(changeExcerpt("x\n", "x\n```js\nconst a = 1;\n```\n").text).toBe("const a = 1;");
    expect(changeExcerpt("x\n", "x\n---\n").kind).toBe("blank");
  });

  it("stays fast on a long note with one change in the middle", () => {
    const lines = Array.from({ length: 20000 }, (_, index) => `- Entry ${index}`);
    const older = lines.join("\n");
    const newer = [...lines.slice(0, 10000), "- Inserted line", ...lines.slice(10000)].join("\n");
    const started = performance.now();
    expect(changeExcerpt(older, newer).text).toBe("Inserted line");
    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe("readableLine", () => {
  it("removes Markdown a reader does not see", () => {
    expect(readableLine("- [x] Call **Mika** about [[Kyoto trip|the trip]]")).toBe("Call Mika about the trip");
    expect(readableLine("> quoted `code` and [link](https://example.com)")).toBe("quoted code and link");
    expect(readableLine("### Heading ###")).toBe("Heading");
  });

  it("cuts long lines with an ellipsis", () => {
    const text = readableLine("a".repeat(400));
    expect(text.length).toBe(140);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("isGenericSubject", () => {
  it("knows backup-tool messages and empty subjects", () => {
    expect(isGenericSubject("vault backup: 2026-12-07 10:00:00")).toBe(true);
    expect(isGenericSubject("Auto commit")).toBe(true);
    expect(isGenericSubject("")).toBe(true);
    expect(isGenericSubject("Send draft to editor")).toBe(false);
  });
});
