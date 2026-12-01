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
});
