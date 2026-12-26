import { applyPatch, diffWordsWithSpace } from "diff";
import { joinParagraphs, paragraphTokens } from "../diff/paragraphs";
import type { RecoveryPatchHunk } from "../recovery-basket/types";
import { tr } from "../i18n";
import type { ChangeLandmark } from "../diff/change-map";
import { arrayPartSteps, finish, linePartSteps, patchHunkSteps, type PatchHunk, type Steps } from "../diff/stepped-diff";

const CONTEXT_LINE_COUNT = 3;
const COLLAPSE_THRESHOLD = 14;
const LONG_PROPERTY_CHARACTER_THRESHOLD = 800;
const LONG_PROPERTY_LINE_THRESHOLD = 12;
/** A longer block is laid out in pieces of this many lines, so drawing it can pause in between. */
const BLOCK_PIECE_LINES = 100;
const SIDE_PIECE_ROWS = 100;

export interface DiffDrawing {
  /** Runs the drawing; without it everything is drawn at once. */
  draw?: (steps: Steps<void>) => void;
  /** Told how many changes there are before they are drawn. */
  onChangeCount?: (count: number) => void;
}

export interface UnifiedDiffOptions extends DiffDrawing {
  ignoreWhitespace: boolean;
  ignoreBlankLines?: boolean;
  onRestoreHunk?: (targetContent: string, hunkNumber: number) => void | Promise<void>;
  onAddHunkToBasket?: (target: HunkRestoreTarget) => void | Promise<void>;
  onLocateLine?: (line: number) => void | Promise<void>;
}

export interface SideBySideDiffOptions extends DiffDrawing {
  ignoreWhitespace: boolean;
  ignoreBlankLines: boolean;
  changesOnly: boolean;
}

export interface HunkRestoreTarget {
  hunkNumber: number;
  currentStart: number;
  lines: string[];
  targetContent: string;
  currentBlock: string;
  historicalBlock: string;
  patch: RecoveryPatchHunk;
}

interface FrontmatterPropertyBlock {
  name: string;
  start: number;
  end: number;
  value: string;
}

export interface CompactedFrontmatterPair {
  before: string;
  after: string;
  collapsedProperties: string[];
}

function frontmatterPropertyBlocks(value: string): {
  lines: string[];
  trailingNewline: boolean;
  blocks: FrontmatterPropertyBlock[];
} {
  const normalized = value.replace(/\r\n/g, "\n");
  const trailingNewline = normalized.endsWith("\n");
  const lines = normalized.split("\n");
  if (trailingNewline) lines.pop();
  if (lines[0]?.trim() !== "---") return { lines, trailingNewline, blocks: [] };
  const closingOffset = lines.slice(1).findIndex((line) => line.trim() === "---");
  if (closingOffset < 0) return { lines, trailingNewline, blocks: [] };
  const closingIndex = closingOffset + 1;
  const blocks: FrontmatterPropertyBlock[] = [];
  let current: Omit<FrontmatterPropertyBlock, "end" | "value"> & { valueLines: string[] } | null = null;
  const flush = (end: number): void => {
    if (!current) return;
    blocks.push({
      name: current.name,
      start: current.start,
      end,
      value: current.valueLines.join("\n").trim()
    });
  };

  for (let index = 1; index < closingIndex; index += 1) {
    const line = lines[index] ?? "";
    const property = /^([^#\s][^:]*):(?:\s*(.*))?$/.exec(line);
    if (property?.[1]) {
      flush(index);
      current = {
        name: property[1].trim(),
        start: index,
        valueLines: property[2] ? [property[2]] : []
      };
    } else if (current) {
      current.valueLines.push(line.trimEnd());
    }
  }
  flush(closingIndex);
  return { lines, trailingNewline, blocks };
}

function isLongProperty(block: FrontmatterPropertyBlock | undefined): boolean {
  if (!block) return false;
  return block.value.length >= LONG_PROPERTY_CHARACTER_THRESHOLD
    || block.end - block.start >= LONG_PROPERTY_LINE_THRESHOLD;
}

function compactPropertyBlock(
  lines: string[],
  block: FrontmatterPropertyBlock,
  state: "same" | "before" | "after" | "removed" | "added"
): void {
  const stateLabel = state === "same"
    ? ""
    : state === "before"
      ? tr(" · 修改前", " · before")
      : state === "after"
        ? tr(" · 修改后", " · after")
        : state === "removed"
          ? tr(" · 删除前", " · before removal")
          : tr(" · 新增", " · added");
  const lineCount = block.end - block.start;
  const size = tr(`${block.value.length} 字符${lineCount > 1 ? ` · ${lineCount} 行` : ""}`, `${block.value.length} characters${lineCount > 1 ? ` · ${lineCount} lines` : ""}`);
  lines[block.start] = tr(`${block.name}: 〈长属性已折叠${stateLabel} · ${size}〉`, `${block.name}: 〈long property folded${stateLabel} · ${size}〉`);
  for (let index = block.start + 1; index < block.end; index += 1) lines[index] = "";
}

function joinDisplayLines(lines: string[], trailingNewline: boolean): string {
  return `${lines.join("\n")}${trailingNewline ? "\n" : ""}`;
}

export function compactLongFrontmatterPair(
  beforeText: string,
  afterText: string
): CompactedFrontmatterPair {
  const before = frontmatterPropertyBlocks(beforeText);
  const after = frontmatterPropertyBlocks(afterText);
  const beforeByName = new Map(before.blocks.map((block) => [block.name, block]));
  const afterByName = new Map(after.blocks.map((block) => [block.name, block]));
  const names = [...new Set([...beforeByName.keys(), ...afterByName.keys()])];
  const collapsedProperties: string[] = [];

  for (const name of names) {
    const beforeBlock = beforeByName.get(name);
    const afterBlock = afterByName.get(name);
    if (!isLongProperty(beforeBlock) && !isLongProperty(afterBlock)) continue;
    const same = beforeBlock?.value === afterBlock?.value;
    if (!same) collapsedProperties.push(name);
    if (beforeBlock) {
      compactPropertyBlock(
        before.lines,
        beforeBlock,
        same ? "same" : afterBlock ? "before" : "removed"
      );
    }
    if (afterBlock) {
      compactPropertyBlock(
        after.lines,
        afterBlock,
        same ? "same" : beforeBlock ? "after" : "added"
      );
    }
  }

  return {
    before: joinDisplayLines(before.lines, before.trailingNewline),
    after: joinDisplayLines(after.lines, after.trailingNewline),
    collapsedProperties
  };
}

// Restore works on the raw text whatever the display hides; with blank lines hidden,
// changes that only add or remove blank lines are left out because they are not shown either.
export function restorableHunks(historicalText: string, currentText: string, ignoreBlankLines: boolean): HunkRestoreTarget[] {
  return finish(restorableHunkSteps(historicalText, currentText, ignoreBlankLines));
}

function* restorableHunkSteps(historicalText: string, currentText: string, ignoreBlankLines: boolean): Steps<HunkRestoreTarget[]> {
  const targets = yield* hunkRestoreTargetSteps(historicalText, currentText);
  if (!ignoreBlankLines) return targets;
  return targets.filter((target) => withoutBlankLines(target.currentBlock) !== withoutBlankLines(target.historicalBlock));
}

export function buildHunkRestoreTargets(
  historicalText: string,
  currentText: string
): HunkRestoreTarget[] {
  return finish(hunkRestoreTargetSteps(historicalText, currentText));
}

function* hunkRestoreTargetSteps(historicalText: string, currentText: string): Steps<HunkRestoreTarget[]> {
  // Each change is restored on its own. Changes are found paragraph by paragraph first: a plain
  // line diff can pair blank lines across two unrelated edits ("removed a sentence here, added an
  // ending there") and turn them into one block, so restoring the sentence would drop the ending.
  const targets: HunkRestoreTarget[] = [];
  for (const targetContent of yield* separateChangeTargetSteps(currentText, historicalText)) {
    yield;
    const patch = yield* localPatchSteps(currentText, targetContent);
    if (!patch) continue;
    const hunk = patch;
    const lines = hunk.lines;
    // "Near line N" points at the first changed line with words on it, not at context or a blank line.
    const firstWords = lines.findIndex((line) => !line.startsWith(" ") && line.slice(1).trim() !== "");
    const firstChange = lines.findIndex((line) => !line.startsWith(" "));
    const leadingContext = firstWords >= 0 ? lines.slice(0, firstWords).filter((line) => !line.startsWith("+")).length : firstChange;
    targets.push({
      hunkNumber: targets.length + 1,
      currentStart: hunk.oldStart + Math.max(0, leadingContext),
      lines,
      targetContent,
      currentBlock: lines
        .filter((line) => !line.startsWith("+"))
        .map((line) => line.slice(1))
        .join("\n"),
      historicalBlock: lines
        .filter((line) => !line.startsWith("-"))
        .map((line) => line.slice(1))
        .join("\n"),
      patch: {
        oldStart: hunk.oldStart,
        oldLines: hunk.oldLines,
        newStart: hunk.newStart,
        newLines: hunk.newLines,
        lines: [...lines]
      }
    });
  }
  return targets;
}

/**
 * The one hunk turning the current text into a target that differs from it in one place. Only the
 * differing region and three lines around it are diffed, so a long note with many changes stays fast.
 */
function* localPatchSteps(currentText: string, targetContent: string): Steps<PatchHunk | null> {
  if (currentText === targetContent) return null;
  let start = 0;
  const shortest = Math.min(currentText.length, targetContent.length);
  while (start < shortest && currentText[start] === targetContent[start]) start++;
  let endCurrent = currentText.length;
  let endTarget = targetContent.length;
  while (endCurrent > start && endTarget > start && currentText[endCurrent - 1] === targetContent[endTarget - 1]) {
    endCurrent--;
    endTarget--;
  }
  // Widen to whole lines, then three more lines each way for context.
  // At the very start there is nothing before it: lastIndexOf would find a line break at 0 and cut the first character off.
  let from = start === 0 ? 0 : currentText.lastIndexOf("\n", start - 1) + 1;
  for (let k = 0; k < 3 && from > 0; k++) from = from < 2 ? 0 : currentText.lastIndexOf("\n", from - 2) + 1;
  let toCurrent = endCurrent;
  let toTarget = endTarget;
  for (let k = 0; k < 4; k++) {
    const nextCurrent = currentText.indexOf("\n", toCurrent);
    const nextTarget = targetContent.indexOf("\n", toTarget);
    if (nextCurrent < 0 || nextTarget < 0) {
      toCurrent = currentText.length;
      toTarget = targetContent.length;
      break;
    }
    toCurrent = nextCurrent + 1;
    toTarget = nextTarget + 1;
  }
  const offset = countNewlines(currentText, from);
  const [hunk] = yield* patchHunkSteps(currentText.slice(from, toCurrent), targetContent.slice(from, toTarget), 1000);
  return hunk ? { ...hunk, oldStart: hunk.oldStart + offset, newStart: hunk.newStart + offset } : null;
}

function countNewlines(text: string, end: number): number {
  let count = 0;
  for (let i = text.indexOf("\n"); i >= 0 && i < end; i = text.indexOf("\n", i + 1)) count++;
  return count;
}

/** The note as it would be with each separate change taken back on its own. */
function* separateChangeTargetSteps(currentText: string, historicalText: string): Steps<string[]> {
  const current = paragraphTokens(currentText);
  const historical = paragraphTokens(historicalText);
  const changes = yield* arrayPartSteps(current, historical, (paragraph) => paragraph.trim());
  const runs: Array<{ start: number; removed: string[]; added: string[] }> = [];
  let index = 0;
  let historicalIndex = 0;
  let run: { start: number; removed: string[]; added: string[] } | null = null;
  for (const change of changes) {
    if (change.added) {
      run ??= { start: index, removed: [], added: [] };
      run.added.push(...change.value);
      historicalIndex += change.value.length;
      continue;
    }
    if (change.removed) {
      run ??= { start: index, removed: [], added: [] };
      run.removed.push(...change.value);
      index += change.value.length;
      continue;
    }
    if (run) runs.push(run);
    run = null;
    // Same words, different spacing (blank lines, trailing spaces): still a change of its own.
    for (let k = 0; k < change.value.length; k++) {
      const mine = current[index + k]!;
      const theirs = historical[historicalIndex + k]!;
      if (mine !== theirs) runs.push({ start: index + k, removed: [mine], added: [theirs] });
    }
    index += change.value.length;
    historicalIndex += change.value.length;
  }
  if (run) runs.push(run);

  const targets: string[] = [];
  for (const { start, removed, added } of runs) {
    yield;
    const before = current.slice(0, start).join("");
    const after = current.slice(start + removed.length).join("");
    const oldPart = removed.join("");
    const newPart = added.join("");
    // A changed paragraph may hold several separate line edits; each stays its own change.
    const pieces = removed.length && added.length ? yield* splitByLineSteps(oldPart, newPart) : [newPart];
    for (const piece of pieces) targets.push(joinParagraphs(before, piece, after, currentText));
  }
  return targets;
}

function* splitByLineSteps(oldPart: string, newPart: string): Steps<string[]> {
  const hunks = yield* patchHunkSteps(oldPart, newPart, 0);
  if (hunks.length <= 1) return [newPart];
  const pieces: string[] = [];
  for (const hunk of hunks) {
    yield;
    const applied = applyPatch(oldPart, { oldFileName: "old", newFileName: "new", oldHeader: "", newHeader: "", hunks: [hunk] });
    if (applied !== false) pieces.push(applied);
  }
  return pieces.length ? pieces : [newPart];
}


function splitDisplayLines(value: string): string[] {
  const withoutFinalNewline = value.endsWith("\n") ? value.slice(0, -1) : value;
  return withoutFinalNewline === "" ? [""] : withoutFinalNewline.split(/\r?\n/);
}

// Each change's first element carries its number and a landmark, so the compare can step through
// changes and find each one in the note, even when blank lines or properties are hidden.
function markChangeAnchor(element: HTMLElement, changeIndex: number, landmark: ChangeLandmark | undefined): void {
  element.addClass("git-note-history-change-anchor");
  element.dataset.changeIndex = String(changeIndex);
  element.tabIndex = -1;
  if (!landmark) return;
  element.dataset.landmarkText = landmark.text;
  element.dataset.landmarkBefore = landmark.before;
  element.dataset.landmarkLine = String(landmark.line);
}

export function readChangeLandmark(element: HTMLElement): ChangeLandmark | null {
  const line = Number(element.dataset.landmarkLine);
  if (!Number.isFinite(line)) return null;
  return { text: element.dataset.landmarkText ?? "", before: element.dataset.landmarkBefore ?? "", line };
}

const lastNonBlank = (lines: string[]): string | undefined => [...lines].reverse().find((line) => line.trim());

/** Calls back for each run of lines, with an element of its own when the block is long. */
function* blockPieceSteps(block: HTMLElement, lineCount: number, fill: (element: HTMLElement, from: number, to: number) => void): Steps<void> {
  for (let from = 0; from < lineCount; from += BLOCK_PIECE_LINES) {
    yield;
    fill(lineCount > BLOCK_PIECE_LINES ? block.createDiv() : block, from, Math.min(from + BLOCK_PIECE_LINES, lineCount));
  }
}

function* longTextSteps(block: HTMLElement, value: string): Steps<void> {
  const lines = value.split(/(?<=\n)/);
  yield* blockPieceSteps(block, lines.length, (element, from, to) => element.appendText(lines.slice(from, to).join("")));
}

function* textBlockSteps(
  container: HTMLElement,
  value: string,
  className: string,
  changeIndex?: number,
  landmark?: ChangeLandmark,
  pair?: { other: string; side: "old" | "new"; ignoreWhitespace?: boolean }
): Steps<void> {
  const block = container.createEl("pre", { cls: `git-note-history-diff-block ${className}` });
  if (changeIndex !== undefined) markChangeAnchor(block, changeIndex, landmark);
  if (!pair) {
    yield* longTextSteps(block, value);
    return;
  }
  // An edited line next to its new form: mark the words that changed, line by line.
  const mine = splitDisplayLines(value);
  const theirs = splitDisplayLines(pair.other);
  let piece: HTMLElement = block;
  for (let index = 0; index < mine.length; index += 1) {
    yield;
    if (mine.length > BLOCK_PIECE_LINES && index % BLOCK_PIECE_LINES === 0) piece = block.createDiv();
    const line = mine[index]!;
    const other = theirs[index] ?? "";
    if (pair.side === "old") renderWordLine(piece, line, other, "old", pair.ignoreWhitespace);
    else renderWordLine(piece, other, line, "new", pair.ignoreWhitespace);
    if (index < mine.length - 1 || value.endsWith("\n")) piece.appendText("\n");
  }
}

function renderNoChanges(
  container: HTMLElement,
  options: { ignoreWhitespace?: boolean; ignoreBlankLines?: boolean } = {}
): void {
  const empty = container.createDiv({ cls: "git-note-history-no-changes" });
  empty.createDiv({ cls: "git-note-history-no-changes-icon", text: "✓" });
  empty.createEl("h4", { text: tr("两个版本内容一致", "Both versions are identical") });
  const ignored = [
    options.ignoreWhitespace ? tr("空格", "whitespace") : "",
    options.ignoreBlankLines ? tr("空行", "blank lines") : ""
  ].filter(Boolean).join(tr("和", " and "));
  empty.createEl("p", {
    text: ignored
      ? tr(`忽略${ignored}后没有检测到文本变化。可以切换到“双预览”查看完整内容。`, `No text changes after ignoring ${ignored}. Switch to "Two previews" to see everything.`)
      : tr("没有需要审阅的文本变化。可以切换到“双预览”查看完整内容。", "No text changes to review. Switch to \"Two previews\" to see everything.")
  });
}

function comparableText(value: string, ignoreWhitespace: boolean): string {
  return ignoreWhitespace ? value.replace(/\s+/g, " ").trim() : value;
}

export function withoutBlankLines(value: string): string {
  const newline = value.includes("\r\n") ? "\r\n" : "\n";
  const trailingNewline = /\r?\n$/.test(value);
  const lines = value.replace(/\r\n/g, "\n").split("\n");
  if (trailingNewline) lines.pop();
  const filtered = lines.filter((line) => line.trim() !== "");
  return `${filtered.join(newline)}${trailingNewline && filtered.length > 0 ? newline : ""}`;
}

function* unchangedBlockSteps(container: HTMLElement, value: string): Steps<void> {
  const lines = value.split("\n");
  if (lines.length <= COLLAPSE_THRESHOLD) {
    yield* textBlockSteps(container, value, "is-unchanged");
    return;
  }

  const leading = lines.slice(0, CONTEXT_LINE_COUNT).join("\n") + "\n";
  const trailing = "\n" + lines.slice(-CONTEXT_LINE_COUNT).join("\n");
  const hidden = lines.slice(CONTEXT_LINE_COUNT, -CONTEXT_LINE_COUNT).join("\n");

  yield* textBlockSteps(container, leading, "is-unchanged");
  const reveal = container.createEl("button", {
    cls: "git-note-history-diff-reveal",
    text: tr(`展开 ${lines.length - CONTEXT_LINE_COUNT * 2} 行未修改内容`, `Show ${lines.length - CONTEXT_LINE_COUNT * 2} unchanged lines`)
  });
  yield* textBlockSteps(container, trailing, "is-unchanged");

  reveal.addEventListener("click", () => {
    const expanded = createEl("pre", { cls: "git-note-history-diff-block is-unchanged" });
    expanded.setText(hidden);
    reveal.replaceWith(expanded);
  });
}

function* hunkActionSteps(
  container: HTMLElement,
  historicalText: string,
  currentText: string,
  options: UnifiedDiffOptions
): Steps<void> {
  if (
    !options.onRestoreHunk
    && !options.onAddHunkToBasket
    && !options.onLocateLine
  ) return;
  const targets = yield* restorableHunkSteps(historicalText, currentText, options.ignoreBlankLines === true);
  if (targets.length === 0) return;

  const section = container.createDiv({ cls: "git-note-history-hunks" });
  section.createEl("h6", { text: tr("局部恢复", "Partial restore") });

  for (const target of targets) {
    yield;
    const card = section.createDiv({ cls: "git-note-history-hunk" });
    const header = card.createDiv({ cls: "git-note-history-hunk-header" });
    header.createSpan({ text: tr(`变更块 ${target.hunkNumber} · 当前第 ${target.currentStart} 行附近`, `Change ${target.hunkNumber} · near line ${target.currentStart}`) });

    const actions = header.createDiv({ cls: "git-note-history-hunk-actions" });
    if (options.onLocateLine) {
      const locate = actions.createEl("button", { text: tr("定位", "Locate") });
      locate.addEventListener("click", () => void options.onLocateLine?.(target.currentStart));
    }

    if (options.onRestoreHunk) {
      const restore = actions.createEl("button", { cls: "mod-warning", text: tr("恢复此块", "Restore this change") });
      restore.addEventListener("click", () => void options.onRestoreHunk?.(target.targetContent, target.hunkNumber));
    }
    if (options.onAddHunkToBasket) {
      const collect = actions.createEl("button", {
        cls: "git-note-history-add-to-basket",
        text: tr("加入恢复篮子", "Add to recovery basket")
      });
      collect.addEventListener("click", () =>
        void options.onAddHunkToBasket?.(target)
      );
    }

    const copyCurrent = actions.createEl("button", { text: tr("复制当前块", "Copy current") });
    copyCurrent.addEventListener("click", () => void navigator.clipboard.writeText(target.currentBlock));
    const copyHistorical = actions.createEl("button", { text: tr("复制历史块", "Copy old") });
    copyHistorical.addEventListener("click", () => void navigator.clipboard.writeText(target.historicalBlock));

    // Say in words what restoring this change does, instead of patch signs that read the other way
    // round from the compare above (there, - is the left version; in a patch, - is the current note).
    const back = target.lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1));
    const gone = target.lines.filter((line) => line.startsWith("-")).map((line) => line.slice(1));
    const shown = (lines: string[]) => lines.filter((line) => line.trim() !== "").join("\n");
    if (shown(back)) {
      card.createDiv({ cls: "git-note-history-hunk-label", text: tr("恢复后加回", "Comes back") });
      yield* longTextSteps(card.createEl("pre", { cls: "git-note-history-hunk-preview is-back" }), shown(back));
    }
    if (shown(gone)) {
      card.createDiv({ cls: "git-note-history-hunk-label", text: tr("恢复后去掉", "Goes away") });
      yield* longTextSteps(card.createEl("pre", { cls: "git-note-history-hunk-preview is-gone" }), shown(gone));
    }
    if (!shown(back) && !shown(gone)) {
      card.createEl("pre", { cls: "git-note-history-hunk-preview", text: tr("只改了空行", "Only blank lines change") });
    } else if (shown(back).replace(/\s+/g, "") === shown(gone).replace(/\s+/g, "")) {
      card.createDiv({ cls: "git-note-history-hunk-label", text: tr("文字相同，只改了空格或换行", "Same words; only spaces or line breaks change") });
    }
  }
}

export function renderUnifiedDiff(
  container: HTMLElement,
  historicalText: string,
  currentText: string,
  options: UnifiedDiffOptions
): void {
  (options.draw ?? finish)(unifiedDiffSteps(container, historicalText, currentText, options));
}

function* unifiedDiffSteps(
  container: HTMLElement,
  historicalText: string,
  currentText: string,
  options: UnifiedDiffOptions
): Steps<void> {
  container.empty();
  const historicalDisplay = options.ignoreBlankLines ? withoutBlankLines(historicalText) : historicalText;
  const currentDisplay = options.ignoreBlankLines ? withoutBlankLines(currentText) : currentText;
  if (comparableText(historicalDisplay, options.ignoreWhitespace) === comparableText(currentDisplay, options.ignoreWhitespace)) {
    options.onChangeCount?.(0);
    renderNoChanges(container, options);
    return;
  }
  const parts = yield* linePartSteps(historicalDisplay, currentDisplay, options.ignoreWhitespace);
  // Blank lines may be hidden here, so landmarks carry text; the line number is only a rough hint.
  const landmarks: ChangeLandmark[] = [];
  let before = "";
  let rightLine = 1;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    const lines = splitDisplayLines(part.value);
    if (!part.added && !part.removed) {
      before = lastNonBlank(lines) ?? before;
      rightLine += lines.length;
      continue;
    }
    const group = [part];
    while (parts[index + 1]?.added || parts[index + 1]?.removed) group.push(parts[++index]!);
    const added = group.filter((item) => item.added).flatMap((item) => splitDisplayLines(item.value));
    landmarks.push({ text: added.find((line) => line.trim()) ?? "", before, line: rightLine });
    rightLine += added.length;
  }
  options.onChangeCount?.(landmarks.length);

  let changeIndex = 0;
  let insideChange = false;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part.added || part.removed) {
      const firstInChange = !insideChange;
      if (firstInChange) changeIndex += 1;
      insideChange = true;
      // A removed block right before an added one with as many lines is an edit: pair them up.
      const partner = part.removed ? parts[index + 1] : parts[index - 1];
      const paired = partner && (part.removed ? partner.added : partner.removed)
        && splitDisplayLines(partner.value).length === splitDisplayLines(part.value).length
        ? { other: partner.value, side: part.removed ? "old" as const : "new" as const, ignoreWhitespace: options.ignoreWhitespace }
        : undefined;
      yield* textBlockSteps(
        container,
        part.value,
        part.added ? "is-added" : "is-removed",
        firstInChange ? changeIndex : undefined,
        firstInChange ? landmarks[changeIndex - 1] : undefined,
        paired
      );
    } else {
      insideChange = false;
      yield* unchangedBlockSteps(container, part.value);
    }
  }

  yield* hunkActionSteps(container, historicalText, currentText, options);
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
let wordSegmenter: unknown;

/**
 * Word-level parts of two lines. Chinese, Japanese and Korean have no spaces between words, so a
 * plain word diff marks the whole paragraph; there the text is split with Intl.Segmenter, which
 * knows the words, and only the words that changed are marked.
 */
// The two blocks of an edit ask for the same pair; each pair is worked out once.
const wordPartsCache = new Map<string, ReturnType<typeof diffWordsWithSpace>>();

function wordParts(oldLine: string, newLine: string) {
  const cacheKey = `${oldLine}\u0000${newLine}`;
  const cached = wordPartsCache.get(cacheKey);
  if (cached) return cached;
  if (wordPartsCache.size > 400) wordPartsCache.clear();
  const parts = computeWordParts(oldLine, newLine);
  wordPartsCache.set(cacheKey, parts);
  return parts;
}

function computeWordParts(oldLine: string, newLine: string) {
  if (CJK.test(oldLine + newLine) && typeof Intl !== "undefined" && "Segmenter" in Intl) {
    // Typed loosely: the project's TypeScript library predates Intl.Segmenter; Obsidian's Chromium has it.
    const IntlWithSegmenter = Intl as unknown as { Segmenter: new (locale: string | undefined, options: { granularity: "word" }) => unknown };
    wordSegmenter ??= new IntlWithSegmenter.Segmenter(undefined, { granularity: "word" });
    // With spaces kept as they are, so a change in spacing still shows on each side.
    return diffWordsWithSpace(oldLine, newLine, { intlSegmenter: wordSegmenter });
  }
  return diffWordsWithSpace(oldLine, newLine);
}

function renderWordLine(
  container: HTMLElement,
  oldLine: string,
  newLine: string,
  side: "old" | "new",
  ignoreWhitespace = false
): void {
  for (const part of wordParts(oldLine, newLine)) {
    if (side === "old" && part.added) continue;
    if (side === "new" && part.removed) continue;
    const span = container.createSpan({ text: part.value });
    // With whitespace ignored, a change that is only spaces is not marked.
    if (ignoreWhitespace && !part.value.trim()) continue;
    if (side === "old" && part.removed) span.addClass("is-word-removed");
    if (side === "new" && part.added) span.addClass("is-word-added");
  }
}

export interface SideRow {
  oldLineNumber: number | null;
  oldText: string;
  newLineNumber: number | null;
  newText: string;
  kind: "same" | "changed" | "old" | "new";
  changeIndex?: number;
}

export type FocusedSideItem =
  | { kind: "row"; row: SideRow }
  | { kind: "omitted"; count: number };

interface SourceLine {
  lineNumber: number;
  text: string;
}

function sourceLines(value: string, ignoreBlankLines: boolean): SourceLine[] {
  return splitDisplayLines(value)
    .map((text, index) => ({ lineNumber: index + 1, text }))
    .filter((line) => !ignoreBlankLines || line.text.trim() !== "");
}

export function buildSideRows(
  oldText: string,
  newText: string,
  options: Pick<SideBySideDiffOptions, "ignoreWhitespace" | "ignoreBlankLines">
): SideRow[] {
  return finish(sideRowSteps(oldText, newText, options));
}

function* sideRowSteps(
  oldText: string,
  newText: string,
  options: Pick<SideBySideDiffOptions, "ignoreWhitespace" | "ignoreBlankLines">
): Steps<SideRow[]> {
  const oldLines = sourceLines(oldText, options.ignoreBlankLines);
  const newLines = sourceLines(newText, options.ignoreBlankLines);
  const parts = yield* arrayPartSteps(oldLines, newLines, (line) => comparableText(line.text, options.ignoreWhitespace));
  const rows: SideRow[] = [];
  let changeIndex = 0;
  let oldOffset = 0;
  let newOffset = 0;

  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part) continue;
    if (!part.added && !part.removed) {
      for (let lineIndex = 0; lineIndex < part.value.length; lineIndex += 1) {
        const oldLine = oldLines[oldOffset + lineIndex]!;
        const newLine = newLines[newOffset + lineIndex]!;
        rows.push({
          oldLineNumber: oldLine.lineNumber,
          oldText: oldLine.text,
          newLineNumber: newLine.lineNumber,
          newText: newLine.text,
          kind: "same"
        });
      }
      oldOffset += part.value.length;
      newOffset += part.value.length;
      continue;
    }

    if (part.removed && parts[index + 1]?.added) {
      changeIndex += 1;
      const oldLines = part.value;
      const addedPart = parts[index + 1];
      const newLines = addedPart?.value ?? [];
      const count = Math.max(oldLines.length, newLines.length);
      for (let rowIndex = 0; rowIndex < count; rowIndex += 1) {
        const oldValue = oldLines[rowIndex];
        const newValue = newLines[rowIndex];
        rows.push({
          oldLineNumber: oldValue?.lineNumber ?? null,
          oldText: oldValue?.text ?? "",
          newLineNumber: newValue?.lineNumber ?? null,
          newText: newValue?.text ?? "",
          kind: "changed",
          changeIndex
        });
      }
      oldOffset += oldLines.length;
      newOffset += newLines.length;
      index += 1;
      continue;
    }

    changeIndex += 1;
    for (const line of part.value) {
      if (part.removed) {
        rows.push({
          oldLineNumber: line.lineNumber,
          oldText: line.text,
          newLineNumber: null,
          newText: "",
          kind: "old",
          changeIndex
        });
      } else {
        rows.push({
          oldLineNumber: null,
          oldText: "",
          newLineNumber: line.lineNumber,
          newText: line.text,
          kind: "new",
          changeIndex
        });
      }
    }
    if (part.removed) oldOffset += part.value.length;
    else newOffset += part.value.length;
  }
  return rows;
}

export function buildFocusedSideItems(rows: SideRow[]): FocusedSideItem[] {
  const items: FocusedSideItem[] = [];
  for (let index = 0; index < rows.length;) {
    if (rows[index]?.kind !== "same") {
      items.push({ kind: "row", row: rows[index]! });
      index += 1;
      continue;
    }
    let end = index;
    while (end < rows.length && rows[end]?.kind === "same") end += 1;
    if (index > 0 && end < rows.length) {
      items.push({ kind: "omitted", count: end - index });
    }
    index = end;
  }
  return items;
}

export function renderSideBySideDiff(
  container: HTMLElement,
  oldText: string,
  newText: string,
  options: SideBySideDiffOptions
): void {
  (options.draw ?? finish)(sideBySideSteps(container, oldText, newText, options));
}

function* sideBySideSteps(
  container: HTMLElement,
  oldText: string,
  newText: string,
  options: SideBySideDiffOptions
): Steps<void> {
  container.empty();
  const rows = yield* sideRowSteps(oldText, newText, options);
  if (rows.every((row) => row.kind === "same")) {
    options.onChangeCount?.(0);
    renderNoChanges(container, options);
    return;
  }
  const grid = container.createDiv({ cls: "git-note-history-side-grid" });
  const renderedAnchors = new Set<number>();
  const landmarks = new Map<number, ChangeLandmark>();
  let before = "";
  let lastRightLine = 0;
  for (const row of rows) {
    if (row.changeIndex === undefined) {
      if (row.newText.trim()) before = row.newText;
      lastRightLine = row.newLineNumber ?? lastRightLine;
      continue;
    }
    const landmark = landmarks.get(row.changeIndex) ?? { text: "", before, line: lastRightLine + 1 };
    if (!landmark.text && row.newText.trim()) {
      landmark.text = row.newText;
      landmark.line = row.newLineNumber ?? landmark.line;
    }
    landmarks.set(row.changeIndex, landmark);
    lastRightLine = row.newLineNumber ?? lastRightLine;
  }
  options.onChangeCount?.(landmarks.size);

  // A long compare is a stack of short grids: adding rows to one grid lays all of them out again.
  // The number columns get their width up front, so the pieces line up.
  const long = rows.length > SIDE_PIECE_ROWS * 2;
  if (long) {
    const last = Math.max(...[oldText, newText].map((text) => text.split("\n").length));
    grid.addClass("is-long");
    grid.style.setProperty("--gnh-line-number-digits", `${Math.max(2, String(last).length)}ch`);
  }
  let piece: HTMLElement | null = null;
  const rowParent = (): HTMLElement => {
    if (!long) return grid;
    if (!piece || piece.childElementCount >= SIDE_PIECE_ROWS * 4) piece = grid.createDiv({ cls: "git-note-history-side-piece" });
    return piece;
  };

  const renderRow = (row: SideRow) => {
    rowParent().createDiv({
      cls: `git-note-history-line-number is-${row.kind} is-base-side`,
      text: row.oldLineNumber?.toString() ?? ""
    });
    const oldCell = rowParent().createDiv({
      cls: `git-note-history-side-line is-${row.kind} is-base-side`
    });
    rowParent().createDiv({
      cls: `git-note-history-line-number is-${row.kind} is-target-side`,
      text: row.newLineNumber?.toString() ?? ""
    });
    const newCell = rowParent().createDiv({
      cls: `git-note-history-side-line is-${row.kind} is-target-side`
    });
    if (row.changeIndex !== undefined && !renderedAnchors.has(row.changeIndex)) {
      renderedAnchors.add(row.changeIndex);
      markChangeAnchor(oldCell, row.changeIndex, landmarks.get(row.changeIndex));
    }

    if (row.kind === "changed") {
      renderWordLine(oldCell, row.oldText, row.newText, "old", options.ignoreWhitespace === true);
      renderWordLine(newCell, row.oldText, row.newText, "new", options.ignoreWhitespace === true);
    } else {
      oldCell.setText(row.oldText);
      newCell.setText(row.newText);
    }
  };

  const renderOmitted = (count: number): void => {
    rowParent().createDiv({
      cls: "git-note-history-side-omitted",
      text: tr(`⋯ ${count} 行未变`, `⋯ ${count} unchanged ${count === 1 ? "line" : "lines"}`)
    });
  };

  const rowSteps = function* (collapseUnchanged: boolean): Steps<void> {
    grid.empty();
    piece = null;
    renderedAnchors.clear();
    if (options.changesOnly) {
      for (const item of buildFocusedSideItems(rows)) {
        yield;
        if (item.kind === "omitted") renderOmitted(item.count);
        else renderRow(item.row);
      }
      return;
    }
    for (let index = 0; index < rows.length;) {
      yield;
      if (!collapseUnchanged || rows[index]?.kind !== "same") {
        renderRow(rows[index]!);
        index += 1;
        continue;
      }
      let end = index;
      while (end < rows.length && rows[end]?.kind === "same") end += 1;
      const runLength = end - index;
      if (runLength <= COLLAPSE_THRESHOLD) {
        for (let cursor = index; cursor < end; cursor += 1) renderRow(rows[cursor]!);
      } else {
        for (let cursor = index; cursor < index + CONTEXT_LINE_COUNT; cursor += 1) renderRow(rows[cursor]!);
        const reveal = rowParent().createEl("button", {
          cls: "git-note-history-side-reveal",
          text: tr(`⋯ ${runLength - CONTEXT_LINE_COUNT * 2} 行未变`, `⋯ ${runLength - CONTEXT_LINE_COUNT * 2} unchanged lines`),
          attr: {
            "aria-label": tr(`展开 ${runLength - CONTEXT_LINE_COUNT * 2} 行未修改内容`, `Show ${runLength - CONTEXT_LINE_COUNT * 2} unchanged lines`)
          }
        });
        reveal.addEventListener("click", () => (options.draw ?? finish)(rowSteps(false)));
        for (let cursor = end - CONTEXT_LINE_COUNT; cursor < end; cursor += 1) renderRow(rows[cursor]!);
      }
      index = end;
    }
  };
  yield* rowSteps(true);
}

export function renderTextDiff(container: HTMLElement, oldText: string, newText: string): void {
  renderUnifiedDiff(container, oldText, newText, { ignoreWhitespace: false });
}
