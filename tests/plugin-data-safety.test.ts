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
import { contentFingerprint } from "../src/history/version-groups";
import type { HistoricalSandboxInspection } from "../src/sandbox/types";

const undo = (id: string, createdAt: string) => ({ id, filePath: "Note.md", content: id, expectedCurrentContent: "x", createdAt, label: id, scope: "file" });

const AT = "2026-01-01T00:00:00.000Z";
const snapshot = (id: string, capturedAt = AT) => ({ schemaVersion: 1, id, filePath: "Note.md", label: id, capturedAt, content: id, contentFingerprint: contentFingerprint(id) });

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

  it("keeps what is in memory when the file is half written or gone", async () => {
    // Obsidian's loadData() does not throw: undefined for a file it cannot parse, null for none.
    for (const unread of [undefined, null, []]) {
      const { instance, file } = await plugin({ schemaVersion: 6, settings: { look: "journal" }, undoStack: [undo("here", "2026-01-02")], localSnapshots: { a: snapshot("a") } });
      instance.loadData = async () => unread;
      await instance.onExternalSettingsChange();
      await instance.savePluginData();
      expect(file.data).toMatchObject({ settings: { look: "journal" }, undoStack: [{ id: "here" }], localSnapshots: { a: { id: "a" } } });
    }
  });

  it("stays closed to saves when a newer version's file is then half written", async () => {
    const { instance, file } = await plugin({ schemaVersion: 6 });
    file.data = { schemaVersion: 99 };
    await instance.onExternalSettingsChange();
    instance.loadData = async () => undefined;
    await instance.onExternalSettingsChange();
    await expect(instance.savePluginData()).rejects.toThrow();
  });
});

describe("plugin data at startup", () => {
  const DATA = "config/plugins/gnh/data.json";
  /** Started on a data file with these bytes, the way Obsidian reads it. */
  const start = async (text: string | null, { copyFails = false, healed }: { copyFails?: boolean; healed?: string } = {}) => {
    const files = new Map<string, string>(text === null ? [] : [[DATA, text]]);
    const adapter = {
      exists: async (path: string) => files.has(path),
      readBinary: async (path: string) => new TextEncoder().encode(files.get(path)).buffer,
      writeBinary: async (path: string, bytes: ArrayBuffer) => {
        if (copyFails) throw new Error("disk full");
        files.set(path, new TextDecoder().decode(bytes));
      }
    };
    const instance = Object.create(GitNoteHistoryPlugin.prototype) as GitNoteHistoryPlugin;
    let reads = 0;
    Object.assign(instance, {
      app: { workspace: { getLeavesOfType: () => [] }, vault: { adapter, configDir: "config" } },
      manifest: { version: "0", id: "gnh", dir: "config/plugins/gnh" },
      dataOperationQueue: Promise.resolve(),
      newerDataError: "",
      refreshOpenViews: vi.fn(),
      loadData: async () => {
        reads += 1;
        if (reads === 2 && healed !== undefined) files.set(DATA, healed);
        const now = files.get(DATA);
        if (now === undefined) return null;
        try { return JSON.parse(now) as unknown; } catch { return undefined; }
      },
      saveData: async (data: unknown) => { files.set(DATA, JSON.stringify(data)); }
    });
    vi.stubGlobal("window", { setTimeout: (run: () => void) => setTimeout(run, 0) });
    try {
      await (instance as unknown as { loadPluginData: () => Promise<void> }).loadPluginData();
    } finally {
      vi.unstubAllGlobals();
    }
    return { instance, files };
  };
  const copies = (files: Map<string, string>) => [...files].filter(([path]) => path !== DATA);

  it("copies a file it cannot read before anything is saved over it", async () => {
    const broken = '{"schemaVersion":6,"localSnapshots":{"a"';
    const { instance, files } = await start(broken);
    expect(files.get(DATA)).toBe(broken);
    expect(copies(files).map(([, text]) => text)).toEqual([broken]);
    await instance.savePluginData();
    expect(copies(files).map(([, text]) => text)).toEqual([broken]);
  });

  it("does not save at all when that copy cannot be made", async () => {
    const broken = '{"schemaVersion":6,';
    const { instance, files } = await start(broken, { copyFails: true });
    await expect(instance.savePluginData()).rejects.toThrow();
    expect(files.get(DATA)).toBe(broken);
    // The file is whole again: read it and save as usual.
    files.set(DATA, JSON.stringify({ schemaVersion: 6, localSnapshots: { a: snapshot("a") } }));
    await instance.onExternalSettingsChange();
    await instance.savePluginData();
    expect(files.get(DATA)).toContain('"a"');
  });

  it("waits for a sync that is still writing", async () => {
    const { instance, files } = await start('{"schemaVersion":6,', { healed: JSON.stringify({ schemaVersion: 6, localSnapshots: { a: snapshot("a") } }) });
    expect(instance.getLocalSnapshotCount()).toBe(1);
    expect(copies(files)).toEqual([]);
  });

  it("writes nothing for a new install until something is saved", async () => {
    const { files } = await start(null);
    expect(files.size).toBe(0);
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
