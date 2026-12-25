import { describe, expect, it } from "vitest";
import { changeExcerpt, isGenericSubject, readableLine } from "../src/history/change-excerpt";

describe("changeExcerpt", () => {
  it("shows moved text after a large reversal", () => {
    const lines = Array.from({ length: 102 }, (_, index) => `Line ${index}`);
    const excerpt = changeExcerpt(lines.join("\n"), [...lines].reverse().join("\n"));
    expect(excerpt).toMatchObject({ kind: "added", text: "Line 101" });
  });

  it("shows the new path when replacing a same-name attachment", () => {
    expect(changeExcerpt("![[old/x.pdf]]", "![[new/x.pdf]]")).toMatchObject({ kind: "added", text: "new/x.pdf" });
    expect(changeExcerpt("![](old/x.png)", "![](new/x.png)")).toMatchObject({ kind: "added", text: "new/x.png" });
    expect(changeExcerpt("![[old/x.pdf|100]]", "![[old/x.pdf|200]]").kind).toBe("formatted");
    expect(changeExcerpt("![Plot](https://example.org/x.png?q=1)", "![Plot](https://example.org/x.png?q=2)"))
      .toMatchObject({ kind: "formatted", text: "Plot" });
  });

  it("hides query parameters when only a local image token changes", () => {
    expect(changeExcerpt("![Plot](./figure.png?token=old)", "![Plot](./figure.png?token=secret)"))
      .toMatchObject({ kind: "formatted", text: "Plot" });
  });

  it("hides query parameters after a file name with brackets", () => {
    expect(changeExcerpt("![Plot](./figure(1).png?token=old)", "![Plot](./figure(1).png?token=secret)"))
      .toMatchObject({ kind: "formatted", text: "Plot" });
  });

  it("shows a changed local image path without its query parameters", () => {
    expect(changeExcerpt("![Plot](./old.png)", "![Plot](./new.png?token=secret&size=2)"))
      .toMatchObject({ kind: "added", text: "./new.png" });
  });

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
    expect(changeExcerpt(older, newer)).toEqual({ kind: "added", text: "把“物哀”这个词单独记下来。", heading: undefined });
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

describe("0.15.0 review regressions", () => {
  it("reports a pure deletion as removed, not the kept line as added", () => {
    expect(changeExcerpt("甲\n保留\n乙\n", "保留\n")).toEqual({ kind: "removed", text: "甲", heading: undefined });
  });

  it("names only the properties that changed", () => {
    const older = "---\na: 1\nb: 1\nc: 1\nd: 1\ne: 1\n---\nBody\n";
    const newer = "---\na: 2\nb: 1\nc: 1\nd: 1\ne: 2\n---\nBody\n";
    expect(changeExcerpt(older, newer)).toEqual({ kind: "properties", text: "a, e" });
  });

  it("shows an added image by its file name", () => {
    expect(changeExcerpt("Results.\n", "Results.\n![](figures/plot.png)\n")).toMatchObject({ kind: "added", text: "plot.png" });
    expect(changeExcerpt("Results.\n", "Results.\n![[chart.png]]\n")).toMatchObject({ kind: "added", text: "chart.png" });
  });

  it("shows the sentence added at the end of a long single-line paragraph", () => {
    const paragraph = "This paragraph keeps going for a while about the plan. ".repeat(4).trim();
    const excerpt = changeExcerpt(`${paragraph}\n`, `${paragraph} Then we moved it to Friday.\n`);
    expect(excerpt.kind).toBe("added");
    expect(excerpt.text).toContain("Then we moved it to Friday.");
    expect(excerpt.text.length).toBeLessThanOrEqual(140);
  });

  it("does not take a heading inside a code block as the section", () => {
    const older = "## 正文\n\n```sh\n## 调试注释\necho hi\n```\n";
    const newer = `${older}新增一句。\n`;
    expect(changeExcerpt(older, newer)).toEqual({ kind: "added", text: "新增一句。", heading: "正文" });
  });

  it("stays fast when the first and last items of a long property list change", () => {
    const items = Array.from({ length: 4000 }, (_, index) => `  - tag${index}`);
    const changed = [...items];
    changed[0] = "  - first";
    changed[3999] = "  - last";
    const older = ["---", "tags:", ...items, "---", "Body", ""].join("\n");
    const newer = ["---", "tags:", ...changed, "---", "Body", ""].join("\n");
    changeExcerpt(older, newer);
    const started = performance.now();
    expect(changeExcerpt(older, newer)).toEqual({ kind: "properties", text: "tags" });
    expect(performance.now() - started).toBeLessThan(20);
  });

  it("says unchanged when the text is identical", () => {
    expect(changeExcerpt("a\nb\n", "a\nb\n").kind).toBe("unchanged");
  });
});

describe("isGenericSubject on hand-written titles", () => {
  it("keeps a hand-written title that starts with a backup word", () => {
    expect(isGenericSubject("Sync meeting moved to Friday")).toBe(false);
    expect(isGenericSubject("Backup plan for the trip")).toBe(false);
    expect(isGenericSubject("Update notes for Kyoto")).toBe(false);
    expect(isGenericSubject("Snapshot of the draft before rewrite")).toBe(false);
  });

  it("still knows the messages backup tools write", () => {
    for (const subject of [
      "sync",
      "Sync: 2026-12-11 10:00",
      "backup 2026-12-11",
      "Snapshot 2026-12-11T10:00:00Z",
      "vault backup: 2026-12-07 10:00:00",
      "vault backup: 2026-12-07 10:00:00 from MacBook",
      "Auto backup",
      "auto-commit",
      "Update notes",
      "Vault update"
    ]) expect(isGenericSubject(subject), subject).toBe(true);
  });
});
