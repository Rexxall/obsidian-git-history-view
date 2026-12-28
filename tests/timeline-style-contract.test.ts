import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const core = readFileSync(new URL("../src/styles/core.css", import.meta.url), "utf8");
const glass = readFileSync(new URL("../src/styles/glass.css", import.meta.url), "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return core.match(new RegExp(`(?:^|\\n\\n|\\*/\\n)${escaped}\\s*\\{([^}]+)\\}`))?.[1] ?? "";
}

describe("timeline style contract", () => {
  it("keeps the full-row activation button as an invisible overlay", () => {
    const trigger = rule(".git-note-history-row-trigger");

    expect(trigger).toContain("position: absolute");
    expect(trigger).toContain("inset: 0");
    expect(trigger).toContain("opacity: 0");
    expect(trigger).toContain("z-index: 1");
  });

  it("renders timeline text and actions above the activation button", () => {
    const content = rule(".git-note-history-commit-content");
    const rail = rule(".git-note-history-rail");
    const actions = rule(".git-note-history-row-actions");

    for (const block of [content, rail, actions]) {
      expect(block).toContain("position: relative");
      expect(block).toContain("z-index: 2");
    }
  });

  it("lets buttons that hold note names and sentences wrap and grow", () => {
    const wrapping = glass.match(/\.git-note-history-path-event,\n[^{]*\.git-note-history-effective-member \{([^}]+)\}/)?.[1] ?? "";
    expect(wrapping).toContain("height: auto");
    expect(wrapping).toContain("white-space: normal");
    expect(wrapping).toContain("overflow-wrap: anywhere");
  });

  it("shows keyboard focus on the row instead of the hidden button", () => {
    expect(rule(".git-note-history-commit.is-focus-visible")).toContain("box-shadow");
  });

  it("gives the row text the full width and lets the change sentence take two lines", () => {
    const row = rule(".git-note-history-commit");
    expect(row).toMatch(/grid-template-columns: calc\(var\(--gnh-rail-x\) \* 2\) minmax\(0, 1fr\);/);

    const actions = rule(".git-note-history-commit > .git-note-history-row-actions");
    expect(actions).toContain("position: absolute");
    expect(actions).toContain("var(--gnh-row-base)");

    // Under a hand-written title as well as in its place, the sentence may take a second line.
    const sentence = rule(".gnh-view .git-note-history-change-text");
    expect(sentence).toContain("-webkit-line-clamp: 2");
    expect(sentence).toContain("white-space: normal");
    expect(sentence).not.toContain("nowrap");

    const removedMember = rule(".git-note-history-effective-member > .git-note-history-member-change.is-removed");
    expect(removedMember).toContain("line-through");

    const heading = rule(".gnh-view .git-note-history-change-heading");
    expect(heading).toContain("flex: 1 1 0");
    expect(heading).toContain("min-width: 4em");
  });

  it("lets the bottom action bar reach the bottom edge so no rows show under it", () => {
    const bar = glass.match(/\.ap\.git-note-history-view > \.git-note-history-action-bar \{([^}]+)\}/)?.[1] ?? "";
    expect(bar).toContain("bottom: calc(-1 * var(--gnh-view-pad-bottom))");
    expect(bar).toContain("padding-bottom: calc(var(--ap-s3) + var(--gnh-view-pad-bottom))");
  });

  it("ships without !important, :has or all, and with the built stylesheet in sync", () => {
    expect(styles.match(/!important/g)).toBeNull();
    expect(styles).not.toMatch(/:has\(/);
    expect(styles).not.toMatch(/(^|[\s;{])all\s*:/);
    expect(styles).toContain(core.trimEnd());
  });
});

describe("formatting-only changes", () => {
  it("are muted like other changes that add no words", () => {
    expect(core).toMatch(/\.git-note-history-change-line\.is-title:is\([^)]*\.is-formatted/);
  });
});
