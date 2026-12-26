import { diffArrays } from "diff";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const obsidian = vi.hoisted(() => {
  /** Just enough of an element to show the restore preview in Node. */
  class FakeElement {
    children: FakeElement[] = [];
    parent: FakeElement | null = null;
    cls = "";
    text = "";
    disabled = false;
    open = false;
    listeners = new Map<string, () => unknown>();
    createEl(_tag: string, options: { cls?: string; text?: string } = {}): FakeElement {
      const child = new FakeElement();
      child.cls = options.cls ?? "";
      child.text = options.text ?? "";
      child.parent = this;
      this.children.push(child);
      return child;
    }
    createDiv(options?: { cls?: string; text?: string }): FakeElement { return this.createEl("div", options); }
    createSpan(options?: { cls?: string; text?: string }): FakeElement { return this.createEl("span", options); }
    addClass(...names: string[]): void { this.cls += ` ${names.join(" ")}`; }
    setText(text: string): void { this.text = text; }
    addEventListener(type: string, listener: () => unknown): void { this.listeners.set(type, listener); }
    insertBefore(fragment: FakeElement, before: FakeElement): void {
      this.children.splice(this.children.indexOf(before), 0, ...fragment.children);
    }
    remove(): void { this.parent!.children = this.parent!.children.filter((child) => child !== this); }
    empty(): void { this.children = []; }
    hide(): void {}
    focus(): void {}
    find(cls: string): FakeElement | undefined {
      return this.cls.split(" ").includes(cls) ? this : this.children.map((child) => child.find(cls)).find(Boolean);
    }
    get textContent(): string { return [this.text, ...this.children.map((child) => child.textContent)].filter(Boolean).join("|"); }
  }
  class FakeButton {
    buttonEl = new FakeElement();
    text = "";
    click: () => unknown = () => {};
    setButtonText(text: string): this { this.text = text; return this; }
    setCta(): this { return this; }
    setDisabled(disabled: boolean): this { this.buttonEl.disabled = disabled; return this; }
    onClick(click: () => unknown): this { this.click = click; return this; }
  }
  return { FakeElement, FakeButton, buttons: [] as FakeButton[], renderMarkdown: vi.fn() };
});

vi.mock("obsidian", () => ({
  Component: class { load(): void {} unload(): void {} },
  MarkdownRenderer: { render: obsidian.renderMarkdown },
  Modal: class {
    modalEl = new obsidian.FakeElement();
    contentEl = new obsidian.FakeElement();
    constructor(public app: unknown) {}
    setTitle(): void {}
    close(): void { (this as unknown as { onClose: () => void }).onClose(); }
  },
  Setting: class {
    addButton(build: (button: InstanceType<typeof obsidian.FakeButton>) => void): this {
      const button = new obsidian.FakeButton();
      obsidian.buttons.push(button);
      build(button);
      return this;
    }
  },
  getLanguage: () => "en",
  setIcon: vi.fn()
}));

import { buildSemanticDiff } from "../src/diff/semantic-diff";
import { readerPieces } from "../src/diff/rendered-diff";
import { extractMarkdownBlocks } from "../src/history/markdown-blocks";
import { RestorePreviewModal } from "../src/ui/restore-preview-modal";

const note = (version: string, paragraphs: number): string =>
  Array.from({ length: paragraphs }, (_, i) => `${version}${i} ${version}${i % 7} shared text ${i % 11}`).join("\n\n");

let timers: Array<() => void> = [];
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
const nextTask = async (): Promise<void> => { timers.shift()?.(); await settle(); };
const allTasks = async (): Promise<void> => { while (timers.length) await nextTask(); };

function openPreview(paragraphs: number, app: object = { vault: { getMarkdownFiles: () => [] }, metadataCache: {} }) {
  obsidian.buttons.length = 0;
  const onConfirm = vi.fn(async () => {});
  const onSaveCopy = vi.fn(async () => {});
  const modal = new RestorePreviewModal(app as never, {
    file: { path: "Big.md" } as never,
    title: "Restore",
    label: "Old version",
    currentContent: note("new", paragraphs),
    targetContent: note("old", paragraphs),
    scope: "file",
    confirmText: "Restore",
    onConfirm,
    onSaveCopy
  } as never);
  modal.onOpen();
  const [cancel, save, confirm] = obsidian.buttons as [typeof obsidian.buttons[0], typeof obsidian.buttons[0], typeof obsidian.buttons[0]];
  const content = modal.contentEl as unknown as InstanceType<typeof obsidian.FakeElement>;
  return { modal, content, cancel, save, confirm, onConfirm, onSaveCopy };
}

describe("restore preview of a big rewritten note", () => {
  beforeEach(() => {
    timers = [];
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock += 1);
    vi.stubGlobal("window", { setTimeout: (task: () => void) => timers.push(task) });
    vi.stubGlobal("createFragment", () => new obsidian.FakeElement());
    obsidian.renderMarkdown.mockClear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps restoring off until the changes are worked out and shown", async () => {
    const { content, cancel, confirm, onConfirm } = openPreview(2000);
    await nextTask();
    await nextTask();
    expect(content.textContent).toContain("Checking the changes…");
    expect(cancel.buttonEl.disabled).toBe(false);
    expect(confirm.buttonEl.disabled).toBe(true);
    await confirm.click();
    expect(onConfirm).not.toHaveBeenCalled();
    await allTasks();
    expect(content.textContent).not.toContain("Checking the changes…");
    expect(content.textContent).toContain("structure changes");
    expect(content.find("git-note-history-restore-checks")).toBeDefined();
    expect(confirm.buttonEl.disabled).toBe(false);
    await confirm.click();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("stops when it is closed", async () => {
    const { modal, content } = openPreview(2000);
    await nextTask();
    await nextTask();
    modal.onClose();
    await nextTask();
    await nextTask();
    expect(timers).toHaveLength(0);
    expect(content.children).toHaveLength(0);
  });

  it("does not turn restoring back on while a copy is being saved", async () => {
    const { save, confirm, onSaveCopy } = openPreview(2000);
    onSaveCopy.mockReturnValue(new Promise(() => {}));
    void save.click();
    await allTasks();
    expect(confirm.buttonEl.disabled).toBe(true);
  });

  it("stays off and says so when the check fails", async () => {
    const { content, confirm, onConfirm } = openPreview(3, { vault: { getMarkdownFiles: () => { throw new Error("vault gone"); } } });
    await allTasks();
    await settle();
    expect(content.textContent).toContain("vault gone");
    expect(confirm.buttonEl.disabled).toBe(true);
    await confirm.click();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("stays off and says so when showing the changes fails half-way", async () => {
    vi.stubGlobal("createFragment", () => Object.assign(new obsidian.FakeElement(), {
      createEl: () => { throw new Error("cannot draw"); }
    }));
    const { content, confirm } = openPreview(3);
    await allTasks();
    await settle();
    expect(content.textContent).toContain("cannot draw");
    expect(confirm.buttonEl.disabled).toBe(true);
  });

  it("is ready without waiting for an ordinary note, and renders the result only when opened", async () => {
    const { content, confirm } = openPreview(2);
    await settle();
    // The one timer focuses the cancel button.
    expect(timers).toHaveLength(1);
    expect(confirm.buttonEl.disabled).toBe(false);
    const sections = content.children.map((child) => child.cls.split(" ")[0]).slice(0, 5);
    expect(sections).toEqual([
      "git-note-history-restore-preflight",
      "git-note-history-restore-checks",
      "git-note-history-restore-wave",
      "git-note-history-restore-result",
      "git-note-history-restore-safety-note"
    ]);
    expect(obsidian.renderMarkdown).not.toHaveBeenCalled();
    const result = content.find("git-note-history-restore-result")!;
    result.open = true;
    result.listeners.get("toggle")!();
    result.listeners.get("toggle")!();
    expect(obsidian.renderMarkdown).toHaveBeenCalledTimes(1);
  });
});

/** The pairing by shared words, heading and nearness, written plainly: every text against every other. */
function plainPairs(before: string[], after: string[]): string[] {
  const words = (text: string): Set<string> => new Set(text.split(" "));
  const parts = diffArrays(before, after);
  const removed = parts.filter((part) => part.removed).flatMap((part) => part.value);
  const added = parts.filter((part) => part.added).flatMap((part) => part.value);
  const used = new Set<string>();
  const pairs: string[] = [];
  for (const old of removed) {
    let best = "";
    let bestScore = 0;
    for (const candidate of added) {
      if (used.has(candidate)) continue;
      const left = words(old);
      const right = words(candidate);
      const shared = [...left].filter((word) => right.has(word)).length;
      const distance = Math.abs(before.indexOf(old) - after.indexOf(candidate)) * 2;
      const score = shared / (left.size + right.size - shared) + 0.25 + Math.max(0, 0.25 - distance / 200);
      if (score > bestScore) [best, bestScore] = [candidate, score];
    }
    if (bestScore < 0.48) continue;
    used.add(best);
    pairs.push(`${old} > ${best}`);
  }
  return pairs.sort();
}

describe("matching rewritten paragraphs", () => {
  it("pairs them as comparing every two texts does", () => {
    let state = 3;
    const random = (limit: number): number => (state = (Math.imul(state, 1103515245) + 12345) >>> 0, (state >>> 8) % limit);
    for (let round = 0; round < 200; round += 1) {
      const paragraphs = (side: string): string[] => Array.from({ length: 1 + random(30) }, (_, i) =>
        [`${side}${i}`, ...Array.from({ length: random(8) }, () => `w${random(12)}`)].join(" "));
      const before = paragraphs("a");
      const after = paragraphs("b");
      const pairs = buildSemanticDiff(before.join("\n\n"), after.join("\n\n"))
        .filter((change) => change.kind === "changed").map((change) => `${change.before} > ${change.after}`).sort();
      expect(pairs).toEqual(plainPairs(before, after));
    }
  });

  it("splits a long run for rendering only where a block starts afresh", () => {
    const pieces = (text: string) => readerPieces(extractMarkdownBlocks(text));
    expect(pieces(note("a", 100))).toHaveLength(1);
    const long = pieces(`${note("a", 250)}\n\n- item\n\n  more\n\n${note("b", 10)}`);
    expect(long.map((piece) => piece.length)).toEqual([100, 100, 62]);
    expect(pieces(`${note("a", 99)}\n\n- one\n\n- two\n\n  more\n\nafter`).map((piece) => piece.length)).toEqual([102, 1]);
    for (const reaching of ["[^1]: note", "[site]: https://example.com", "%% hidden", "<div>", "$$\nx"]) {
      expect(pieces(`${note("a", 250)}\n\n${reaching}`)).toHaveLength(1);
    }
  });
});
