import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planPutBack } from "../src/restore/put-back";

const last = "I used to plan.\n\nIn Kyoto I planned two things.\n\nThe best plans leave one afternoon empty.\n\nOn Sunday it rained.\n";
const now = "I used to plan.\n\nIn Kyoto I planned two things.\n\nOn Sunday it rained.\n\nTwo plans and one spare idea.\n";

describe("put back one sentence", () => {
  it("puts the paragraph back after the one it followed, and changes nothing else", () => {
    const result = planPutBack(last, now, "one afternoon empty");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.targetContent).toBe("I used to plan.\n\nIn Kyoto I planned two things.\n\nThe best plans leave one afternoon empty.\n\nOn Sunday it rained.\n\nTwo plans and one spare idea.\n");
    expect(result.plan.anchor).toEqual({ side: "after", text: "In Kyoto I planned two things." });
  });

  it("uses the paragraph below when the one above is gone", () => {
    const edited = "I used to plan.\n\nOn Sunday it rained.\n";
    const result = planPutBack(last, edited, "one afternoon empty");
    expect(result.ok && result.plan.targetContent).toBe("I used to plan.\n\nThe best plans leave one afternoon empty.\n\nOn Sunday it rained.\n");
  });

  it("does not guess when neither neighbour is in the note any more", () => {
    expect(planPutBack(last, "Something else entirely.\n", "one afternoon empty")).toEqual({ ok: false, reason: "no-place" });
  });

  it.each([
    ["README.md", "Restore this paragraph", /uniquely|only one|single possible/i],
    ["README_zh.md", "放回所在段落", /唯一|只有一处/],
    ["README.ja.md", "Restore this paragraph", /一意|一つに|1 か所に/]
  ] as const)("explains the placement limit in %s", (file, action, condition) => {
    const edited = "I used to plan.\n\nThe plan changed.\n\nSunday was sunny.\n";
    expect(planPutBack(last, edited, "one afternoon empty")).toEqual({ ok: false, reason: "no-place" });
    const lines = readFileSync(file, "utf8").split("\n").filter((line) => /^[|-]/.test(line) && line.includes(action));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(condition);
  });

  it("says when the text is still there or was never in that version", () => {
    expect(planPutBack(last, last, "one afternoon empty")).toEqual({ ok: false, reason: "still-present" });
    expect(planPutBack(last, now, "not in it")).toEqual({ ok: false, reason: "not-found" });
  });

  it("keeps Windows line endings and properties", () => {
    const lastCrlf = "---\r\ntags: a\r\n---\r\nA\r\n\r\nB gone\r\n\r\nC\r\n";
    const nowCrlf = "---\r\ntags: a\r\n---\r\nA\r\n\r\nC\r\n";
    const result = planPutBack(lastCrlf, nowCrlf, "gone");
    expect(result.ok && result.plan.targetContent).toBe(lastCrlf);
  });

  it("does not place by a neighbour that appears twice", () => {
    const twice = "Same.\n\nGone here.\n\nEnd.\n";
    const current = "Same.\n\nSame.\n\nEnd.\n";
    const result = planPutBack(twice, current, "gone here");
    expect(result.ok && result.plan.anchor).toEqual({ side: "before", text: "End." });
  });

  it("puts back one list item between the items still there", () => {
    const result = planPutBack("- 红色\n- 失落句\n- 蓝色\n", "- 红色\n- 蓝色\n", "失落句");
    expect(result.ok && result.plan.targetContent).toBe("- 红色\n- 失落句\n- 蓝色\n");
  });

  it("keeps a fenced code block whole and does not add a second fence", () => {
    const past = "北岸\n\n```\nfirst\n\n失落句\n```\n\n南岸\n";
    const now = "北岸\n\n南岸\n";
    const result = planPutBack(past, now, "失落句");
    expect(result.ok && result.plan.targetContent).toBe(past);
    expect(planPutBack(past, "北岸\n\n```\nfirst\n```\n\n南岸\n", "失落句")).toEqual({ ok: false, reason: "partly-present" });
  });

  it("does not repeat a heading right above the first paragraph", () => {
    const result = planPutBack("# 出行\n失落句\n\n南岸\n", "# 出行\n\n南岸\n", "失落句");
    expect(result.ok && result.plan.targetContent.match(/# 出行/g)?.length).toBe(1);
  });

  it("stops when part of the paragraph is still there", () => {
    expect(planPutBack("北岸\n\n前半保留。失落句\n\n南岸\n", "北岸\n\n前半保留。\n\n南岸\n", "失落句")).toEqual({ ok: false, reason: "partly-present" });
  });

  it("starts the body on its own line after properties that end the file", () => {
    const result = planPutBack("---\ntags: a\n---\n失落句\n", "---\ntags: a\n---", "失落句");
    expect(result.ok && result.plan.targetContent).toBe("---\ntags: a\n---\n失落句");
  });

  it("writes the note's own line endings and adds at the end only to an empty body", () => {
    const result = planPutBack("北岸\n\n失落句\n\n南岸\n", "北岸\r\n\r\n南岸\r\n", "失落句");
    expect(result.ok && result.plan.targetContent).toBe("北岸\r\n\r\n失落句\r\n\r\n南岸\r\n");
    expect(planPutBack("失落句\n", "新的开篇\n", "失落句")).toEqual({ ok: false, reason: "no-place" });
  });

  it("reads an empty properties block and a later horizontal rule correctly", () => {
    const past = "---\n---\n北岸\n\n失落句\n\n---\n\n南岸\n";
    const result = planPutBack(past, "---\n---\n北岸\n\n---\n\n南岸\n", "失落句");
    expect(result.ok && result.plan.targetContent).toBe(past);
  });
});

