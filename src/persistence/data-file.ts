import type { DataAdapter } from "obsidian";

/**
 * What data.json holds right now. Obsidian's loadData() never throws: it gives null when there is no
 * file, and undefined when the file is there but empty, half written or damaged.
 */
export type DataFileRead =
  | { state: "ok"; data: object }
  | { state: "missing" }
  | { state: "unreadable" };

/** A sync tool is usually done within a second. */
const RETRY_AFTER = [100, 300, 600];

export function isPluginData(value: unknown): value is object {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Reads data.json at startup, trying again for about a second while it is there but unreadable. */
export async function readDataFile(load: () => Promise<unknown>): Promise<DataFileRead> {
  for (let attempt = 0; ; attempt++) {
    const value = await load().catch(() => undefined);
    if (isPluginData(value)) return { state: "ok", data: value };
    if (value === null) return { state: "missing" };
    if (attempt === RETRY_AFTER.length) return { state: "unreadable" };
    await new Promise((resolve) => window.setTimeout(resolve, RETRY_AFTER[attempt]));
  }
}

/**
 * Copies the bytes of a file that stays unreadable beside it, before anything is saved over it.
 * `backup` is empty when the file held nothing. "unreadable" means no copy could be made: the file
 * must then be left alone.
 */
export async function setDataFileAside(
  adapter: DataAdapter,
  directory: string,
  day: string
): Promise<DataFileRead | { state: "aside"; backup: string }> {
  const dataPath = `${directory}/data.json`;
  try {
    if (!(await adapter.exists(dataPath))) return { state: "missing" };
    const bytes = await adapter.readBinary(dataPath);
    const text = new TextDecoder().decode(bytes);
    if (!text.trim()) return { state: "aside", backup: "" };
    try {
      // Whole again since the last try.
      const value: unknown = JSON.parse(text);
      if (isPluginData(value)) return { state: "ok", data: value };
    } catch {
      // Not JSON: that is why it is copied.
    }
    let backup = `${directory}/data-unreadable-${day}.json`;
    for (let copy = 2; await adapter.exists(backup); copy++) {
      backup = `${directory}/data-unreadable-${day}-${copy}.json`;
    }
    await adapter.writeBinary(backup, bytes);
    return { state: "aside", backup };
  } catch {
    return { state: "unreadable" };
  }
}
