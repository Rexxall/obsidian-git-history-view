import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => {
  class Base {}
  return {
    App: Base, Component: Base, FileSystemAdapter: Base, ItemView: Base, MarkdownRenderer: Base, MarkdownView: Base,
    Menu: Base, Modal: Base, Notice: Base, Plugin: Base, PluginSettingTab: Base, Setting: Base, TFile: Base, TFolder: Base,
    WorkspaceLeaf: Base, SuggestModal: Base, FuzzySuggestModal: Base, Platform: {},
    getLanguage: () => "en", normalizePath: (value: string) => value, setIcon: vi.fn(), setTooltip: vi.fn()
  };
});

import GitNoteHistoryPlugin from "../src/main";
import type { HistoricalSandboxInspection } from "../src/sandbox/types";

const undo = (id: string, createdAt: string) => ({ id, filePath: "Note.md", content: id, expectedCurrentContent: "x", createdAt, label: id, scope: "file" });

/** The plugin with its data file in memory; nothing here touches a vault, a disk or Git. */
async function plugin(disk: Record<string, unknown>) {
  const file = { data: disk };
  const instance = Object.create(GitNoteHistoryPlugin.prototype) as GitNoteHistoryPlugin;
  Object.assign(instance, {
    app: { workspace: { getLeavesOfType: () => [] } },
    manifest: { version: "0" },
    dataOperationQueue: Promise.resolve(),
    refreshOpenViews: vi.fn(),
    loadData: async () => structuredClone(file.data),
    saveData: async (data: Record<string, unknown>) => { file.data = structuredClone(data); }
  });
  await (instance as unknown as { loadPluginData: () => Promise<void> }).loadPluginData();
  return { instance, file };
}

describe("plugin data changed by another device", () => {
  it("is kept by the next save here, together with this device's undo copies", async () => {
    const { instance, file } = await plugin({ schemaVersion: 6, undoStack: [undo("here", "2026-01-02")] });
    file.data = { ...file.data, undoStack: [undo("there", "2026-01-01")], fileReviewStates: { "/r\u001fNote.md": { milestones: {}, detailMode: "preview" } } };
    await instance.onExternalSettingsChange();
    await instance.savePluginData();
    expect(file.data.fileReviewStates).toHaveProperty(["/r\u001fNote.md"]);
    expect((file.data.undoStack as Array<{ id: string }>).map((item) => item.id)).toEqual(["there", "here"]);
  });

  it("is not saved over when it comes from a newer version", async () => {
    const { instance, file } = await plugin({ schemaVersion: 6 });
    file.data = { schemaVersion: 99, future: true };
    await instance.onExternalSettingsChange();
    await expect(instance.savePluginData()).rejects.toThrow();
    expect(file.data).toEqual({ schemaVersion: 99, future: true });
  });

  it("keeps what is in memory when the file cannot be read", async () => {
    const { instance, file } = await plugin({ schemaVersion: 6, undoStack: [undo("here", "2026-01-02")] });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    instance.loadData = async () => { throw new SyntaxError("half written"); };
    await instance.onExternalSettingsChange();
    await instance.savePluginData();
    expect(file.data.undoStack).toHaveLength(1);
    quiet.mockRestore();
  });
});

describe("deleting a historical sandbox", () => {
  const seen = { availability: "ready", headHash: "a", changedPaths: [], untrackedPaths: [], hasChanges: false } as unknown as HistoricalSandboxInspection;
  const sandbox = async (now: Partial<HistoricalSandboxInspection>) => {
    const { instance } = await plugin({ schemaVersion: 6 });
    const manager = { inspect: vi.fn(async () => ({ ...seen, ...now })), remove: vi.fn(async () => undefined) };
    Object.assign(instance, { historicalSandboxes: { one: { id: "one" } }, historicalSandboxManager: manager });
    return { instance, manager };
  };

  it("stops when notes were edited in it after the page was drawn", async () => {
    for (const now of [{ changedPaths: ["Note.md"] }, { untrackedPaths: ["New.md"] }, { headHash: "b" }]) {
      const { instance, manager } = await sandbox(now);
      await expect(instance.removeHistoricalSandbox("one", seen)).rejects.toThrow();
      expect(manager.remove).not.toHaveBeenCalled();
      expect(instance.getHistoricalSandboxes()).toHaveLength(1);
    }
  });

  it("deletes it when it is as shown", async () => {
    const { instance, manager } = await sandbox({});
    await instance.removeHistoricalSandbox("one", seen);
    expect(manager.remove).toHaveBeenCalledOnce();
    expect(instance.getHistoricalSandboxes()).toHaveLength(0);
  });
});
