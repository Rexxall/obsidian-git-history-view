import { beforeEach, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import type { RecoveryBasketState } from "../src/recovery-basket/types";
import { createRecoveryBasket, createRecoveryBasketItem, createRecoveryPatches } from "../src/recovery-basket/planner";

const mocks = vi.hoisted(() => ({
  previews: [] as Array<{ title: string; targetContent: string; onConfirm: () => Promise<void> }>,
  notices: [] as string[]
}));
vi.mock("obsidian", () => ({
  ItemView: class {},
  MarkdownRenderer: { render: vi.fn() },
  Notice: class { constructor(message: string) { mocks.notices.push(message); } },
  TFile: class {},
  Modal: class {},
  getLanguage: () => "en",
  setIcon: vi.fn()
}));
vi.mock("../src/ui/restore-preview-modal", () => ({
  RestorePreviewModal: class {
    constructor(_app: unknown, options: (typeof mocks.previews)[number]) { mocks.previews.push(options); }
    open(): void {}
  }
}));
vi.mock("../src/ui/confirm-modal", () => ({ ConfirmActionModal: class {} }));
import { GitRecoveryBasketView } from "../src/views/recovery-basket-view";

const middle = Array.from({ length: 12 }, (_, index) => `line ${index}\n`).join("");
const note = `New opening\n${middle}New ending\n`;
const item = (label: string, target: string) => createRecoveryBasketItem({
  filePath: "Note.md", kind: "hunk", label, source: { versionKey: "v", label: "old" },
  patches: createRecoveryPatches(note, target), previewBefore: "", previewAfter: ""
});
const opening = item("opening", `Old opening\n${middle}New ending\n`);
const ending = item("ending", `New opening\n${middle}`);

interface Internals {
  refresh: () => Promise<void>;
  confirmApply: (plan: unknown) => void;
  plan: { targetContent: string };
}

function setup() {
  let stored: RecoveryBasketState = { ...createRecoveryBasket("Note.md", note), items: [opening] };
  let content = note;
  const file = new TFile();
  file.path = "Note.md";
  file.extension = "md";
  const restore = vi.fn(async (_file: unknown, _target: string) => true);
  const view = Object.create(GitRecoveryBasketView.prototype) as Internals;
  Object.assign(view, {
    app: { vault: { getFileByPath: () => file, read: async () => content } },
    plugin: {
      getRecoveryBasket: () => structuredClone(stored),
      restoreService: { restore },
      clearRecoveryBasket: vi.fn(async () => true),
      refreshOpenViews: vi.fn()
    },
    filePath: "Note.md", generation: 0, actionInFlight: false, render: vi.fn()
  });
  return {
    view, restore,
    add: (next: typeof opening) => { stored = { ...stored, items: [...stored.items, next] }; },
    replaceWith: (items: Array<typeof opening>) => { stored = { ...stored, items }; },
    edit: (text: string) => { content = text; }
  };
}

beforeEach(() => { mocks.previews.length = 0; mocks.notices.length = 0; });

describe("the recovery basket writes what its preview showed", () => {
  it("writes exactly the previewed text", async () => {
    const { view, restore } = setup();
    await view.refresh();
    view.confirmApply(view.plan);
    await mocks.previews[0]!.onConfirm();
    expect(restore.mock.calls[0]![1]).toBe(mocks.previews[0]!.targetContent);
  });

  it("does not open a preview of an outdated page: it shows the new item first", async () => {
    const { view, restore, add } = setup();
    await view.refresh();
    const shown = view.plan;
    add(ending);
    view.confirmApply(shown);
    expect(mocks.previews).toHaveLength(0);
    expect(mocks.notices.join()).toMatch(/basket changed/i);
    await vi.waitFor(() => expect(view.plan.targetContent).toBe(`Old opening\n${middle}`));
    expect(restore).not.toHaveBeenCalled();
  });

  it.each([
    ["an item is added", (s: ReturnType<typeof setup>) => s.add(ending)],
    ["an item is swapped for another", (s: ReturnType<typeof setup>) => s.replaceWith([ending])],
    ["an identical item is added, which changes only the count", (s: ReturnType<typeof setup>) => s.add({ ...opening, id: "copy" })],
    ["the note is edited", (s: ReturnType<typeof setup>) => s.edit(`${note}More.\n`)]
  ])("writes nothing when %s while the preview is open", async (_name, change) => {
    const state = setup();
    await state.view.refresh();
    state.view.confirmApply(state.view.plan);
    change(state);
    await mocks.previews[0]!.onConfirm();
    expect(state.restore).not.toHaveBeenCalled();
    expect(mocks.notices).toHaveLength(1);
  });
});
