import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async () => ({
  App: class {},
  Component: class {},
  FuzzySuggestModal: class {},
  ItemView: class {},
  MarkdownRenderer: { render: vi.fn() },
  Menu: class {},
  Modal: class {},
  Notice: vi.fn(),
  Setting: class {},
  TFile: class {},
  TFolder: class {},
  WorkspaceLeaf: class {},
  getLanguage: () => "en",
  normalizePath: (value: string) => value,
  parseYaml: (await import("./obsidian-runtime")).parseYaml,
  setIcon: vi.fn()
}));

import { renderSideBySideDiff } from "../src/ui/diff-renderer";
import { GitHistoryDetailView } from "../src/views/detail-view";

/** Just enough of an element to draw a compare in Node. */
class FakeElement {
  children: FakeElement[] = [];
  dataset: Record<string, string> = {};
  tabIndex = 0;
  text = "";
  scrollTop = 0;
  scrollHeight = 0;
  scrolledTo = 0;
  styles = new Map<string, string>();
  style = {
    setProperty: (name: string, value: string) => this.styles.set(name, value),
    removeProperty: (name: string) => this.styles.delete(name)
  };
  constructor(public cls = "", text = "") { this.text = text; }
  createEl(_tag: string, options: { cls?: string; text?: string } = {}): FakeElement {
    const child = new FakeElement(options.cls, options.text);
    this.children.push(child);
    return child;
  }
  createDiv(options?: { cls?: string; text?: string }): FakeElement { return this.createEl("div", options); }
  createSpan(options?: { cls?: string; text?: string }): FakeElement { return this.createEl("span", options); }
  get childElementCount(): number { return this.children.length; }
  addClass(name: string): void { this.cls += ` ${name}`; }
  toggleClass(): void {}
  setAttribute(): void {}
  addEventListener(): void {}
  setText(text: string): void { this.text = text; }
  appendText(text: string): void { this.createSpan({ text }); }
  empty(): void { this.children = []; }
  focus(): void {}
  scrollIntoView(): void { this.scrolledTo += 1; }
  all(): FakeElement[] { return [this, ...this.children.flatMap((child) => child.all())]; }
  find(cls: string): FakeElement[] { return this.all().filter((item) => item.cls.split(" ").includes(cls)); }
  querySelector(selector: string): FakeElement | null {
    const index = /data-change-index="(\d+)"/.exec(selector)?.[1];
    return (index ? this.all().find((item) => item.dataset.changeIndex === index) : this.find(selector.slice(1))[0]) ?? null;
  }
  querySelectorAll(): FakeElement[] { return []; }
}

const note = (version: string, lines = 4000): string => Array.from({ length: lines }, (_, i) => i % 10 ? `${version} line ${i}` : `kept ${i}`).join("\n");

interface ViewInternals {
  generation: number;
  drawing: number;
  loading: boolean;
  changeMap: unknown[];
  targetContent: string;
  contentEl: FakeElement;
  loadComparison: () => Promise<void>;
  onClose: () => Promise<void>;
  scrollToChange: (index: number) => void;
  drawingOptions: () => object;
}

let timers: Array<() => void> = [];
const nextTask = async (): Promise<void> => { timers.shift()?.(); for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
const allTasks = async (): Promise<void> => { while (timers.length) await nextTask(); };

function makeView(lines?: number): { view: ViewInternals; render: ReturnType<typeof vi.fn>; body: FakeElement } {
  const view = Object.create(GitHistoryDetailView.prototype) as ViewInternals;
  const contentEl = new FakeElement();
  const render = vi.fn();
  Object.assign(view, {
    contentEl,
    render,
    generation: 0,
    drawing: 0,
    heldHeight: 0,
    changeTotal: null,
    pendingChange: null,
    currentChangeIndex: 0,
    changeMap: [],
    modifyTimer: null,
    resizeObserver: null,
    focusLayoutState: null,
    app: { vault: { getFileByPath: () => null } },
    request: {
      filePath: "Big.md",
      readOnly: true,
      baseContentOverride: note("old", lines),
      targetContentOverride: note("new", lines)
    }
  });
  return { view, render, body: contentEl.createDiv({ cls: "git-note-history-review-body" }) };
}

const side = (view: ViewInternals, body: FakeElement, lines?: number): void =>
  renderSideBySideDiff(body as unknown as HTMLElement, note("old", lines), note("new", lines), {
    ignoreWhitespace: false,
    ignoreBlankLines: false,
    changesOnly: true,
    ...view.drawingOptions()
  } as Parameters<typeof renderSideBySideDiff>[3]);

describe("comparing a big rewritten note", () => {
  beforeEach(() => {
    timers = [];
    let clock = 0;
    // Every look at the clock takes a millisecond, so slices do not depend on this computer's speed.
    vi.spyOn(performance, "now").mockImplementation(() => clock += 1);
    vi.stubGlobal("window", { setTimeout: (task: () => void) => timers.push(task), clearTimeout: () => {} });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("lets the window breathe while it works out the changes", async () => {
    const { view, render } = makeView();
    const loaded = view.loadComparison();
    await nextTask();
    expect(view.loading).toBe(true);
    expect(render).toHaveBeenCalledTimes(1);
    await allTasks();
    await loaded;
    expect(view.loading).toBe(false);
    expect(view.changeMap).toHaveLength(400);
  });

  it("drops the work when another note is opened or the view is closed", async () => {
    const { view, render } = makeView();
    const loaded = view.loadComparison();
    await nextTask();
    await view.onClose();
    await allTasks();
    await loaded;
    expect(view.changeMap).toEqual([]);
    expect(view.targetContent).toBe("");
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("draws in slices, keeps the page height meanwhile, and stops for a newer drawing", async () => {
    const { view, body } = makeView();
    view.contentEl.scrollTop = 500;
    view.contentEl.scrollHeight = 9000;
    side(view, body);
    while (timers.length && body.find("git-note-history-side-line").length === 0) await nextTask();
    const drawn = body.find("git-note-history-side-line").length;
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(7200);
    expect(body.styles.get("min-height")).toBe("9000px");
    view.drawing += 1;
    await allTasks();
    expect(body.find("git-note-history-side-line")).toHaveLength(drawn);
    side(view, body);
    await allTasks();
    expect(body.find("git-note-history-side-line")).toHaveLength(7200);
    expect(body.styles.has("min-height")).toBe(false);
  });

  it("goes to a change that was not drawn yet once it is", async () => {
    const { view, body } = makeView();
    side(view, body);
    while (timers.length && body.find("git-note-history-side-line").length === 0) await nextTask();
    view.scrollToChange(399);
    await allTasks();
    expect(view.contentEl.querySelector('[data-change-index="400"]')?.scrolledTo).toBe(1);
    expect(view.contentEl.querySelector('[data-change-index="1"]')?.scrolledTo).toBe(0);
  });

  it("draws an ordinary note at once", () => {
    const { view, body } = makeView();
    side(view, body, 10);
    expect(timers).toHaveLength(0);
    expect(body.find("git-note-history-side-line")).toHaveLength(18);
    expect(body.find("git-note-history-side-piece")).toHaveLength(0);
  });
});
