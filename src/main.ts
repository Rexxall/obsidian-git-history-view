import { existsSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import path from "node:path";
import {
  type Command,
  FileSystemAdapter,
  MarkdownView,
  Notice,
  normalizePath,
  type ObsidianProtocolData,
  Plugin,
  setIcon,
  setTooltip,
  TFile,
  TFolder,
  WorkspaceLeaf
} from "obsidian";
import { GitClient, GitCommandError } from "./git/git-client";
import { isChineseInterface, tr } from "./i18n";
import { setWorkEventConfigDirectory } from "./work-events/work-event";
import { formatTimeAgo } from "./history/relative-time";
import {
  buildVersionMarkdownLink,
  parseVersionLinkParams,
  VERSION_LINK_ACTION
} from "./history/version-link";
import type {
  DetailMode,
  DetailRequest,
  FileReviewState,
  GitCommitVersion,
  GitNoteHistorySettings,
  GitNoteStatus,
  GitRepositoryContext,
  PersistedPluginData,
  ReviewCommitSummary,
  ReviewInboxCheckpoint,
  RestoreReceipt,
  UndoSnapshot,
  VersionMilestoneInput
} from "./models";
import { RestoreService } from "./restore/restore-service";
import { DEFAULT_SETTINGS, GitNoteHistorySettingTab } from "./settings";
import {
  GIT_NOTE_HISTORY_VIEW_TYPE,
  GIT_START_GUIDE_URL,
  GitNoteHistoryView
} from "./views/history-view";
import { HistoryDemoModal } from "./ui/demo-modal";
import {
  GIT_NOTE_HISTORY_DETAIL_VIEW_TYPE,
  GitHistoryDetailView
} from "./views/detail-view";
import {
  GIT_WORKSPACE_REVIEW_VIEW_TYPE,
  GitWorkspaceReviewView
} from "./views/workspace-review-view";
import { LineHistoryModal } from "./ui/line-history-modal";
import {
  GIT_CONFLICT_RESOLVER_VIEW_TYPE,
  GitConflictResolverView
} from "./views/conflict-resolver-view";
import { RestoreHistoryModal } from "./ui/restore-history-modal";
import { contentFingerprint } from "./history/version-groups";
import {
  clearReviewCheckpointMilestone,
  setReviewCheckpointMilestone
} from "./history/milestones";
import {
  CURRENT_DATA_SCHEMA_VERSION,
  type DeviceRecords,
  mergeDeviceRecords,
  migratePluginData,
  migrateReviewStatePath,
  REVIEW_STATE_KEY_SEPARATOR,
  rehomeMovedRepositoryStates
} from "./persistence/plugin-data";
import { isPluginData, readDataFile, setDataFileAside } from "./persistence/data-file";
import { BlockAgeModal } from "./ui/block-age-modal";
import {
  markReviewInboxItemState,
  setReviewInboxItemSnoozed
} from "./review/review-state";
import type {
  WorkEventFileChange,
  WorkEventRequest,
  WorkEventSnapshot
} from "./work-events/types";
import {
  GIT_WORK_EVENT_VIEW_TYPE,
  GitWorkEventView
} from "./views/work-event-view";
import {
  KnowledgeTraceSetupModal,
  type KnowledgeTraceSetupValue
} from "./ui/knowledge-trace-modal";
import {
  GIT_KNOWLEDGE_TRACE_VIEW_TYPE,
  GitKnowledgeTraceView,
  type KnowledgeTraceViewRun
} from "./views/knowledge-trace-view";
import {
  KnowledgeVersionMaterializer,
  type KnowledgeWorkingSnapshot
} from "./knowledge-trace/version-materializer";
import { traceKnowledgeBoundary } from "./knowledge-trace/boundary-search";
import type {
  RecoveryBasketItem,
  RecoveryBasketState
} from "./recovery-basket/types";
import {
  appendRecoveryBasketItem,
  createRecoveryBasket
} from "./recovery-basket/planner";
import {
  GIT_RECOVERY_BASKET_VIEW_TYPE,
  GitRecoveryBasketView
} from "./views/recovery-basket-view";
import { HistoricalSandboxManager } from "./sandbox/sandbox-manager";
import type {
  HistoricalSandboxInspection,
  HistoricalSandboxPatchExport,
  HistoricalSandboxRecord
} from "./sandbox/types";
import {
  GIT_HISTORICAL_SANDBOX_VIEW_TYPE,
  GitHistoricalSandboxView
} from "./views/historical-sandbox-view";
import type { LocalHistorySnapshot } from "./history-sources/local-snapshots";
import { LocalSnapshotStore } from "./history-sources/local-snapshots";
import { HistorySourceBus, providerHandoffProbe } from "./history-sources/history-source-bus";
import type {
  HistorySourceAdapter,
  HistorySourceSnapshot,
  HistorySourceVersion
} from "./history-sources/types";
import {
  GIT_HISTORY_SOURCE_VIEW_TYPE,
  GitHistorySourceView
} from "./views/history-source-view";
import {
  GIT_KNOWLEDGE_GRAPH_VIEW_TYPE,
  GitKnowledgeGraphView
} from "./views/knowledge-graph-view";
import {
  GIT_PROVENANCE_LENS_VIEW_TYPE,
  GitProvenanceLensView
} from "./views/provenance-lens-view";
import {
  buildKnowledgeGraphTimeline,
  GRAPH_TIME_MACHINE_MAX_CONTENT_BYTES,
  GRAPH_TIME_MACHINE_MAX_VERSIONS,
  type KnowledgeGraphTimeline,
  type KnowledgeGraphVersion
} from "./knowledge-graph/time-machine";
import type {
  ReviewAnnotation,
  ReviewAnnotationBlockAnchor,
  ReviewAnnotationStatus
} from "./annotations/types";
import {
  annotationBlockAnchor,
  buildMarkdownReviewPackage,
  decodeGitNotesReview,
  encodeGitNotesReview,
  MAX_REVIEW_ANNOTATIONS,
  MAX_REVIEW_ANNOTATIONS_PER_FILE
} from "./annotations/review-annotations";
import { findBlockAtLines } from "./history/markdown-blocks";
import { ReviewAnnotationModal } from "./ui/review-annotation-modal";
import {
  GIT_REVIEW_ANNOTATIONS_VIEW_TYPE,
  GitReviewAnnotationsView
} from "./views/review-annotations-view";
import {
  GIT_HISTORY_HEALTH_VIEW_TYPE,
  GitHistoryHealthView
} from "./views/history-health-view";
import type { GitHistoryHealthSnapshot } from "./health/types";

function clonePlainData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function workEventSnapshotLabel(capturedAt: string): string {
  const date = new Date(capturedAt);
  if (Number.isNaN(date.getTime())) return tr("工作区快照", "Working copy snapshot");
  const time = new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
  return tr(`工作区快照 · ${time}`, `Working copy snapshot · ${time}`);
}

const MAX_ACTIVE_HISTORICAL_SANDBOXES = 8;
/** Startup and note switches settle for this long before the status bar asks Git. */
const NOTE_STATUS_SETTLE_MS = 200;
const MAX_TOTAL_HISTORICAL_SANDBOXES = 24;

export default class GitNoteHistoryPlugin extends Plugin {
  settings: GitNoteHistorySettings = { ...DEFAULT_SETTINGS };
  gitClient!: GitClient;
  restoreService!: RestoreService;
  private knowledgeVersionMaterializer!: KnowledgeVersionMaterializer;
  private undoStack: UndoSnapshot[] = [];
  private restoreReceipts: RestoreReceipt[] = [];
  private recoveryBaskets: Record<string, RecoveryBasketState> = {};
  private historicalSandboxes: Record<string, HistoricalSandboxRecord> = {};
  private localSnapshots: Record<string, LocalHistorySnapshot> = {};
  private reviewAnnotations: Record<string, ReviewAnnotation> = {};
  private historicalSandboxManager!: HistoricalSandboxManager;
  private fileReviewStates: Record<string, FileReviewState> = {};
  private reviewInboxCheckpoints: Record<string, ReviewInboxCheckpoint> = {};
  private dataOperationQueue: Promise<void> = Promise.resolve();
  /** Set while the data file belongs to a newer version of the plugin or can be neither read nor copied; nothing is saved over it. */
  private newerDataError = "";
  private detailOpenGeneration = 0;
  private pendingDetailLeaf: Promise<WorkspaceLeaf> | null = null;
  private workEventOpenGeneration = 0;
  private pendingWorkEventLeaf: Promise<WorkspaceLeaf> | null = null;
  private knowledgeTraceOpenGeneration = 0;
  private pendingKnowledgeTraceLeaf: Promise<WorkspaceLeaf> | null = null;
  private recoveryBasketOpenGeneration = 0;
  private pendingRecoveryBasketLeaf: Promise<WorkspaceLeaf> | null = null;
  private historicalSandboxOpenGeneration = 0;
  private pendingHistoricalSandboxLeaf: Promise<WorkspaceLeaf> | null = null;
  private historySourceOpenGeneration = 0;
  private pendingHistorySourceLeaf: Promise<WorkspaceLeaf> | null = null;
  private knowledgeGraphOpenGeneration = 0;
  private pendingKnowledgeGraphLeaf: Promise<WorkspaceLeaf> | null = null;
  private provenanceLensOpenGeneration = 0;
  private pendingProvenanceLensLeaf: Promise<WorkspaceLeaf> | null = null;
  private reviewAnnotationsOpenGeneration = 0;
  private pendingReviewAnnotationsLeaf: Promise<WorkspaceLeaf> | null = null;
  private historyHealthOpenGeneration = 0;
  private pendingHistoryHealthLeaf: Promise<WorkspaceLeaf> | null = null;
  private readonly pendingHistoricalSandboxCreates = new Map<
    string,
    Promise<HistoricalSandboxRecord>
  >();
  private isUnloading = false;
  private noteStatusEl: HTMLElement | null = null;
  private noteStatusGeneration = 0;
  private noteStatusTimer: number | null = null;

  /** Lab tools stay registered but hidden until the setting is on; ids and hotkeys are unchanged. */
  private addLabCommand(command: Command): Command {
    const enabled = (): boolean => this.settings.showLabTools;
    const wrapped: Command = { ...command };
    if (command.callback) {
      const run = command.callback;
      delete wrapped.callback;
      wrapped.checkCallback = (checking) => {
        if (!enabled()) return false;
        if (!checking) run();
        return true;
      };
    } else if (command.checkCallback) {
      const check = command.checkCallback;
      wrapped.checkCallback = (checking) => (enabled() ? check(checking) : false);
    } else if (command.editorCheckCallback) {
      const check = command.editorCheckCallback;
      wrapped.editorCheckCallback = (checking, editor, view) => (enabled() ? check(checking, editor, view) : false);
    }
    return this.addCommand(wrapped);
  }

  async onload(): Promise<void> {
    this.isUnloading = false;
    await this.loadPluginData();
    setWorkEventConfigDirectory(this.app.vault.configDir);

    this.gitClient = new GitClient(this.app, () => this.settings);
    this.historicalSandboxManager = this.createHistoricalSandboxManager();
    this.knowledgeVersionMaterializer = new KnowledgeVersionMaterializer(
      this.gitClient
    );
    this.restoreService = new RestoreService(this.app, {
      getStack: () => this.undoStack,
      getReceipts: () => this.restoreReceipts,
      mutateHistory: (mutation, shouldPersist) =>
        this.mutateRestoreHistory(mutation, shouldPersist)
    });

    this.registerView(
      GIT_NOTE_HISTORY_VIEW_TYPE,
      (leaf) => new GitNoteHistoryView(leaf, this)
    );
    this.registerView(
      GIT_NOTE_HISTORY_DETAIL_VIEW_TYPE,
      (leaf) => new GitHistoryDetailView(leaf, this)
    );
    this.registerView(
      GIT_WORKSPACE_REVIEW_VIEW_TYPE,
      (leaf) => new GitWorkspaceReviewView(leaf, this)
    );
    this.registerView(
      GIT_CONFLICT_RESOLVER_VIEW_TYPE,
      (leaf) => new GitConflictResolverView(leaf, this)
    );
    this.registerView(
      GIT_WORK_EVENT_VIEW_TYPE,
      (leaf) => new GitWorkEventView(leaf, this)
    );
    this.registerView(
      GIT_KNOWLEDGE_TRACE_VIEW_TYPE,
      (leaf) => new GitKnowledgeTraceView(leaf, {
        trace: (setup, signal) => this.runKnowledgeTrace(setup, signal),
        openComparison: (request) => this.openDetail(request),
        isFrozenWorkspaceStale: (filePath, snapshot) =>
          this.isKnowledgeTraceWorkspaceStale(filePath, snapshot)
      })
    );
    this.registerView(
      GIT_RECOVERY_BASKET_VIEW_TYPE,
      (leaf) => new GitRecoveryBasketView(leaf, this)
    );
    this.registerView(
      GIT_HISTORICAL_SANDBOX_VIEW_TYPE,
      (leaf) => new GitHistoricalSandboxView(leaf, this)
    );
    this.registerView(
      GIT_HISTORY_SOURCE_VIEW_TYPE,
      (leaf) => new GitHistorySourceView(leaf, this)
    );
    this.registerView(
      GIT_KNOWLEDGE_GRAPH_VIEW_TYPE,
      (leaf) => new GitKnowledgeGraphView(leaf, this)
    );
    this.registerView(
      GIT_PROVENANCE_LENS_VIEW_TYPE,
      (leaf) => new GitProvenanceLensView(leaf, this)
    );
    this.registerView(
      GIT_REVIEW_ANNOTATIONS_VIEW_TYPE,
      (leaf) => new GitReviewAnnotationsView(leaf, this)
    );
    this.registerView(
      GIT_HISTORY_HEALTH_VIEW_TYPE,
      (leaf) => new GitHistoryHealthView(leaf, this)
    );

    this.addRibbonIcon("history", tr("打开当前笔记的 Git 历史", "Open Git history of the current note"), () => {
      void this.activateHistoryView(this.app.workspace.getActiveFile(), { focus: true });
    });
    // The review inbox and sandboxes are lab views: their icons show only while lab tools are on,
    // and follow the setting without a reload.
    this.labRibbonIcons = [
      this.addRibbonIcon("list-checks", tr("打开复查收件箱", "Open review inbox"), () => {
        void this.activateWorkspaceReview();
      }),
      this.addRibbonIcon("boxes", tr("打开历史沙盒", "Open historical sandbox"), () => {
        void this.openHistoricalSandboxManager();
      })
    ];
    this.showLabRibbon();
    // Obsidian restores the ribbon's own layout once the workspace is ready and shows every icon again,
    // so hide the lab icons a second time after that.
    this.app.workspace.onLayoutReady(() => this.showLabRibbon());

    this.addCommand({
      id: "compare-current-note-with-last-commit",
      name: tr("将当前笔记与上次提交对比", "Compare the current note with its last commit"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) void this.compareWithLastCommit(file);
        return available;
      }
    });

    this.addCommand({
      id: "open-example",
      name: tr("看示例（不读仓库）", "See an example (no repository needed)"),
      callback: () => new HistoryDemoModal(this.app, GIT_START_GUIDE_URL).open()
    });

    this.registerObsidianProtocolHandler(VERSION_LINK_ACTION, (params) => {
      void this.openVersionLink(params);
    });
    this.setupNoteStatus();

    this.addCommand({
      id: "open-current-note-git-history",
      name: tr("打开当前笔记的 Git 历史", "Open Git history of the current note"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) void this.activateHistoryView(file, { focus: true });
        return available;
      }
    });

    this.addLabCommand({
      id: "open-git-workspace-review",
      name: tr("打开复查收件箱", "Open review inbox"),
      callback: () => void this.activateWorkspaceReview()
    });

    this.addLabCommand({
      id: "open-current-working-event",
      name: tr("查看当前未提交工作", "Show current uncommitted work"),
      callback: () => {
        const file = this.app.workspace.getActiveFile();
        void this.openWorkEvent({
          ...(file?.extension === "md" ? { anchorVaultPath: file.path } : {}),
          source: { kind: "working" }
        });
      }
    });

    this.addCommand({
      id: "open-current-note-git-history-main",
      name: tr("在中央完整打开当前笔记的 Git 时间线", "Open the full Git timeline of the current note in the main area"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) void this.activateHistoryInMain(file);
        return available;
      }
    });

    this.addCommand({
      id: "show-selected-paragraph-history",
      name: tr("查看当前段落或选中文本的 Git 历史", "Show Git history of the current paragraph or selection"),
      editorCheckCallback: (checking, editor, view) => {
        if (!view.file || view.file.extension !== "md") return false;
        if (!checking) {
          const selection = editor.listSelections()[0];
          const cursor = editor.getCursor();
          let start = selection ? Math.min(selection.anchor.line, selection.head.line) : cursor.line;
          let end = selection ? Math.max(selection.anchor.line, selection.head.line) : cursor.line;
          if (!editor.somethingSelected()) {
            while (start > 0 && editor.getLine(start - 1).trim() !== "") start -= 1;
            while (end < editor.lineCount() - 1 && editor.getLine(end + 1).trim() !== "") end += 1;
          }
          const selectedText = Array.from({ length: end - start + 1 }, (_, index) =>
            editor.getLine(start + index)
          ).join("\n");
          new LineHistoryModal(this.app, this, view.file, start + 1, end + 1, selectedText).open();
        }
        return true;
      }
    });

    this.addLabCommand({
      id: "trace-current-note-knowledge-boundary",
      name: tr("追踪当前笔记的知识变化边界", "Trace where the current note changed"),
      editorCheckCallback: (checking, editor, view) => {
        if (!view.file || view.file.extension !== "md") return false;
        if (!checking) {
          const selectedText = editor.somethingSelected()
            ? editor.getSelection()
            : "";
          this.openKnowledgeTraceSetup(view.file, selectedText);
        }
        return true;
      }
    });

    this.addLabCommand({
      id: "show-current-note-content-age",
      name: tr("打开当前笔记的内容年龄镜头", "Show content age of the current note"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) new BlockAgeModal(this.app, this, file).open();
        return available;
      }
    });

    this.addCommand({
      id: "resolve-current-note-git-conflict",
      name: tr("打开当前笔记的三栏 Git 冲突解决器", "Resolve Git conflict in the current note"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) void this.activateConflictResolver(file);
        return available;
      }
    });

    this.addCommand({
      id: "refresh-current-note-git-history",
      name: tr("刷新当前笔记的 Git 历史", "Refresh Git history of the current note"),
      callback: () => this.refreshOpenViews()
    });

    this.addCommand({
      id: "undo-last-git-restore",
      name: tr("撤销上次 Git 恢复", "Undo last restore"),
      checkCallback: (checking) => {
        if (!this.restoreService.canUndo()) return false;
        if (!checking) {
          void this.restoreService
            .undoLastRestore()
            .then(async (file) => {
              await this.app.workspace.getLeaf(false).openFile(file);
              this.refreshOpenViews();
            })
            .catch((error: unknown) => {
              new Notice(error instanceof Error ? error.message : String(error), 8000);
            });
        }
        return true;
      }
    });

    this.addCommand({
      id: "show-git-restore-history",
      name: tr("查看 Git 恢复历史与撤销栈", "Show restore history and undo stack"),
      callback: () => new RestoreHistoryModal(this.app, this).open()
    });

    this.addCommand({
      id: "open-current-note-recovery-basket",
      name: tr("打开当前笔记的恢复篮子", "Open recovery basket for the current note"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) {
          void this.openRecoveryBasket(file);
        }
        return available;
      }
    });

    this.addLabCommand({
      id: "open-historical-sandbox-manager",
      name: tr("打开历史沙盒管理器", "Open historical sandbox manager"),
      callback: () => void this.openHistoricalSandboxManager()
    });

    this.addLabCommand({
      id: "open-current-note-history-sources",
      name: tr("查看当前笔记的全部历史来源", "Show all history sources of the current note"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) void this.openHistorySources(file);
        return available;
      }
    });

    this.addLabCommand({
      id: "open-current-note-knowledge-graph-time-machine",
      name: tr("打开当前笔记的知识图谱时间机", "Open knowledge graph playback for the current note"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) {
          void this.openKnowledgeGraphTimeMachine(file);
        }
        return available;
      }
    });

    this.addLabCommand({
      id: "open-current-note-provenance-lens",
      name: tr("打开当前笔记的来源可信度镜头", "Open provenance lens for the current note"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) {
          void this.openProvenanceLens(file);
        }
        return available;
      }
    });

    this.addLabCommand({
      id: "open-current-note-review-annotations",
      name: tr("打开当前笔记的版本批注", "Open version annotations of the current note"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) void this.openReviewAnnotations(file);
        return available;
      }
    });

    this.addLabCommand({
      id: "annotate-current-note-version",
      name: tr("批注当前笔记的工作区版本", "Annotate the working version of the current note"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) void this.addWorkingVersionAnnotation(file);
        return available;
      }
    });

    this.addLabCommand({
      id: "annotate-selected-markdown-block",
      name: tr("批注当前段落或选中内容块", "Annotate the current paragraph or selected block"),
      editorCheckCallback: (checking, editor, view) => {
        if (!view.file || view.file.extension !== "md") return false;
        if (!checking) {
          const selection = editor.listSelections()[0];
          const cursor = editor.getCursor();
          const startLine = selection
            ? Math.min(selection.anchor.line, selection.head.line)
            : cursor.line;
          const endLine = selection
            ? Math.max(selection.anchor.line, selection.head.line)
            : cursor.line;
          void this.addWorkingVersionAnnotation(view.file, { startLine, endLine });
        }
        return true;
      }
    });

    this.addLabCommand({
      id: "open-current-note-history-health",
      name: tr("打开当前笔记的历史健康中心", "Open history health of the current note"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) void this.openHistoryHealth(file);
        return available;
      }
    });

    this.addLabCommand({
      id: "mark-current-note-git-history-reviewed",
      name: tr("把当前笔记标记为已复查", "Mark the current note as reviewed"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const available = file?.extension === "md";
        if (available && !checking && file) {
          void (async () => {
            try {
              const [history, content] = await Promise.all([
                this.gitClient.loadFileHistory(file),
                this.app.vault.read(file)
              ]);
              const latest = history.commits[0];
              if (!latest) {
                new Notice(tr("这篇笔记还没有可作为复查点的 Git 提交。", "This note has no Git commit to use as a review point yet."));
                return;
              }
              await this.markReviewed(history.context, latest, contentFingerprint(content));
              new Notice(tr(`已复查到 ${latest.shortHash}。`, `Reviewed up to ${latest.shortHash}.`));
              this.refreshOpenViews();
            } catch (error) {
              new Notice(error instanceof Error ? error.message : String(error), 8000);
            }
          })();
        }
        return available;
      }
    });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        menu.addItem((item) =>
          item
            .setTitle(tr("查看 Git 历史", "Show Git history"))
            .setIcon("history")
            .onClick(() => void this.activateHistoryView(file))
        );
        if (!this.settings.showLabTools) return;
        menu.addItem((item) =>
          item
            .setTitle(tr("查看全部历史来源", "Show all history sources"))
            .setIcon("layers-3")
            .onClick(() => void this.openHistorySources(file))
        );
        menu.addItem((item) =>
          item
            .setTitle(tr("打开知识图谱时间机", "Open knowledge graph playback"))
            .setIcon("orbit")
            .onClick(() => void this.openKnowledgeGraphTimeMachine(file))
        );
        menu.addItem((item) =>
          item
            .setTitle(tr("打开来源可信度镜头", "Open provenance lens"))
            .setIcon("scan-eye")
            .onClick(() => void this.openProvenanceLens(file))
        );
        menu.addItem((item) =>
          item
            .setTitle(tr("打开版本批注", "Open version annotations"))
            .setIcon("message-square-text")
            .onClick(() => void this.openReviewAnnotations(file))
        );
        menu.addItem((item) =>
          item
            .setTitle(tr("检查历史健康", "Check history health"))
            .setIcon("activity")
            .onClick(() => void this.openHistoryHealth(file))
        );
      })
    );
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (!(file instanceof TFile) && !(file instanceof TFolder)) return;
        const includeDescendants = file instanceof TFolder;
        const nextPath = file.path;
        // Reserve the review-data migration before any modal can write to the new path.
        const reviewMigration = this.migrateVaultReviewPath(
          oldPath,
          nextPath,
          includeDescendants
        );
        const restoreMigration = this.restoreService.renameFilePath(
          oldPath,
          nextPath,
          includeDescendants
        );
        const basketMigration = this.renameRecoveryBasketPath(
          oldPath,
          nextPath,
          includeDescendants
        );
        const localSnapshotMigration = this.renameLocalSnapshotsPath(
          oldPath,
          nextPath,
          includeDescendants
        );
        const annotationMigration = this.renameReviewAnnotationPath(
          oldPath,
          nextPath,
          includeDescendants
        );
        void (async () => {
          const [
            reviewResult,
            restoreResult,
            basketResult,
            localSnapshotResult,
            annotationResult
          ] = await Promise.allSettled([
            reviewMigration,
            restoreMigration,
            basketMigration,
            localSnapshotMigration,
            annotationMigration
          ]);
          if (reviewResult.status === "rejected") {
            const reason: unknown = reviewResult.reason;
            new Notice(
              tr(`重命名后未能迁移版本里程碑：${reason instanceof Error ? reason.message : String(reason)}`, `Could not move version milestones after the rename: ${reason instanceof Error ? reason.message : String(reason)}`),
              9000
            );
          }
          if (restoreResult.status === "rejected") {
            const reason: unknown = restoreResult.reason;
            new Notice(
              tr(`重命名后未能迁移恢复记录：${reason instanceof Error ? reason.message : String(reason)}`, `Could not move restore records after the rename: ${reason instanceof Error ? reason.message : String(reason)}`),
              9000
            );
          }
          if (basketResult.status === "rejected") {
            const reason: unknown = basketResult.reason;
            new Notice(
              tr(`重命名后未能迁移恢复篮子：${reason instanceof Error ? reason.message : String(reason)}`, `Could not move the recovery basket after the rename: ${reason instanceof Error ? reason.message : String(reason)}`),
              9000
            );
          }
          if (localSnapshotResult.status === "rejected") {
            const reason: unknown = localSnapshotResult.reason;
            new Notice(
              tr(`重命名后未能迁移本地快照：${reason instanceof Error ? reason.message : String(reason)}`, `Could not move local snapshots after the rename: ${reason instanceof Error ? reason.message : String(reason)}`),
              9000
            );
          }
          if (annotationResult.status === "rejected") {
            const reason: unknown = annotationResult.reason;
            new Notice(
              tr(`重命名后未能迁移版本批注：${reason instanceof Error ? reason.message : String(reason)}`, `Could not move version annotations after the rename: ${reason instanceof Error ? reason.message : String(reason)}`),
              9000
            );
          }
          this.refreshOpenViews();
        })();
      })
    );

    this.addSettingTab(new GitNoteHistorySettingTab(this.app, this));
    void this.showHistoricalSandboxIdentity();
  }

  private createHistoricalSandboxManager(): HistoricalSandboxManager {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      throw new Error(tr("历史沙盒只支持使用本地文件系统的桌面 Vault。", "Historical sandboxes need a desktop vault on the local file system."));
    }
    const pluginDirectory = path.resolve(
      adapter.getBasePath(),
      this.manifest.dir
        ?? path.join(this.app.vault.configDir, "plugins", this.manifest.id)
    );
    return new HistoricalSandboxManager({
      gitExecutable: this.settings.gitExecutable,
      configDir: this.app.vault.configDir,
      ...(this.settings.sandboxStorageRoot
        ? { storageRoot: this.settings.sandboxStorageRoot }
        : {}),
      bundleSource: {
        pluginId: this.manifest.id,
        pluginVersion: this.manifest.version,
        directory: pluginDirectory
      }
    });
  }

  reloadHistoricalSandboxManager(): void {
    this.historicalSandboxManager = this.createHistoricalSandboxManager();
  }

  private async showHistoricalSandboxIdentity(): Promise<void> {
    const markerPath = `${this.app.vault.configDir}/.git-note-history-sandbox.json`;
    try {
      if (!(await this.app.vault.adapter.exists(markerPath))) return;
      const raw = await this.app.vault.adapter.read(markerPath);
      const record = JSON.parse(raw) as Partial<HistoricalSandboxRecord>;
      if (
        record.schemaVersion !== 1
        || (record.mode !== "capsule" && record.mode !== "editable")
        || !record.source?.shortHash
      ) return;
      const label = record.mode === "capsule"
        ? tr(`只读时间胶囊 · ${record.source.shortHash}`, `Read-only time capsule · ${record.source.shortHash}`)
        : tr(`可编辑历史沙盒 · ${record.source.shortHash}`, `Editable historical sandbox · ${record.source.shortHash}`);
      const status = this.addStatusBarItem();
      status.addClass("git-note-history-sandbox-status");
      status.setText(label);
      status.setAttribute(
        "title",
        tr("这是隔离的历史仓库，不是当前主工作区。", "This is an isolated historical repository, not your main workspace.")
      );
      new Notice(tr(`${label}：这是隔离的历史 Vault。`, `${label}: this is an isolated historical vault.`), 8000);
    } catch {
      // A malformed marker must not prevent the plugin from loading.
    }
  }

  onunload(): void {
    this.isUnloading = true;
    if (this.noteStatusTimer) window.clearTimeout(this.noteStatusTimer);
    this.detailOpenGeneration += 1;
    this.pendingDetailLeaf = null;
    this.workEventOpenGeneration += 1;
    this.pendingWorkEventLeaf = null;
    this.knowledgeTraceOpenGeneration += 1;
    this.pendingKnowledgeTraceLeaf = null;
    this.recoveryBasketOpenGeneration += 1;
    this.pendingRecoveryBasketLeaf = null;
    this.historicalSandboxOpenGeneration += 1;
    this.pendingHistoricalSandboxLeaf = null;
    this.historySourceOpenGeneration += 1;
    this.pendingHistorySourceLeaf = null;
    this.knowledgeGraphOpenGeneration += 1;
    this.pendingKnowledgeGraphLeaf = null;
    this.provenanceLensOpenGeneration += 1;
    this.pendingProvenanceLensLeaf = null;
    this.reviewAnnotationsOpenGeneration += 1;
    this.pendingReviewAnnotationsLeaf = null;
    this.historyHealthOpenGeneration += 1;
    this.pendingHistoryHealthLeaf = null;
  }

  async openHistoryHealth(file: TFile): Promise<void> {
    if (this.isUnloading || file.extension !== "md") return;
    const generation = ++this.historyHealthOpenGeneration;
    const pending = this.pendingHistoryHealthLeaf;
    const leafPromise = pending ?? (async () => {
      const existing = this.app.workspace
        .getLeavesOfType(GIT_HISTORY_HEALTH_VIEW_TYPE)
        .find((candidate) => candidate.getRoot() === this.app.workspace.rootSplit);
      if (existing) return existing;
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({
        type: GIT_HISTORY_HEALTH_VIEW_TYPE,
        active: true
      });
      return leaf;
    })();
    if (!pending) this.pendingHistoryHealthLeaf = leafPromise;
    let leaf: WorkspaceLeaf;
    try {
      leaf = await leafPromise;
    } finally {
      if (this.pendingHistoryHealthLeaf === leafPromise) {
        this.pendingHistoryHealthLeaf = null;
      }
    }
    if (this.isUnloading) {
      leaf.detach();
      return;
    }
    if (generation !== this.historyHealthOpenGeneration) return;
    await this.app.workspace.revealLeaf(leaf);
    if (generation !== this.historyHealthOpenGeneration || this.isUnloading) return;
    if (leaf.view instanceof GitHistoryHealthView) await leaf.view.setFile(file);
  }

  async openHealthSignalComparison(
    file: TFile,
    snapshot: GitHistoryHealthSnapshot,
    index: number
  ): Promise<void> {
    const target = snapshot.history.commits[index];
    if (!target) throw new Error(tr("找不到这条 Git revision。", "This Git revision was not found."));
    const older = snapshot.history.commits[index + 1];
    if (older) {
      await this.openDetail({
        filePath: file.path,
        repositoryRoot: snapshot.context.repositoryRoot,
        base: { kind: "commit", commit: older },
        target: { kind: "commit", commit: target },
        initialMode: "side-by-side",
        readOnly: true,
        allowRecoveryCollection: false
      });
      return;
    }
    const targetContent = await this.gitClient.getFileContent(
      snapshot.context.repositoryRoot,
      target.hash,
      target.historicalPath
    );
    await this.openDetail({
      filePath: file.path,
      repositoryRoot: snapshot.context.repositoryRoot,
      base: { kind: "working", label: tr("文件尚不存在", "File does not exist yet") },
      target: { kind: "commit", commit: target },
      initialMode: "side-by-side",
      readOnly: true,
      allowRecoveryCollection: false,
      baseContentOverride: "",
      targetContentOverride: targetContent
    });
  }

  async openReviewAnnotations(file: TFile): Promise<void> {
    if (this.isUnloading || file.extension !== "md") return;
    const generation = ++this.reviewAnnotationsOpenGeneration;
    const pending = this.pendingReviewAnnotationsLeaf;
    const leafPromise = pending ?? (async () => {
      const existing = this.app.workspace
        .getLeavesOfType(GIT_REVIEW_ANNOTATIONS_VIEW_TYPE)
        .find((candidate) => candidate.getRoot() === this.app.workspace.rootSplit);
      if (existing) return existing;
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({
        type: GIT_REVIEW_ANNOTATIONS_VIEW_TYPE,
        active: true
      });
      return leaf;
    })();
    if (!pending) this.pendingReviewAnnotationsLeaf = leafPromise;
    let leaf: WorkspaceLeaf;
    try {
      leaf = await leafPromise;
    } finally {
      if (this.pendingReviewAnnotationsLeaf === leafPromise) {
        this.pendingReviewAnnotationsLeaf = null;
      }
    }
    if (this.isUnloading) {
      leaf.detach();
      return;
    }
    if (generation !== this.reviewAnnotationsOpenGeneration) return;
    await this.app.workspace.revealLeaf(leaf);
    if (generation !== this.reviewAnnotationsOpenGeneration || this.isUnloading) return;
    if (leaf.view instanceof GitReviewAnnotationsView) await leaf.view.setFile(file);
  }

  async openProvenanceLens(file: TFile): Promise<void> {
    if (this.isUnloading || file.extension !== "md") return;
    const generation = ++this.provenanceLensOpenGeneration;
    const pending = this.pendingProvenanceLensLeaf;
    const leafPromise = pending ?? (async () => {
      const existing = this.app.workspace
        .getLeavesOfType(GIT_PROVENANCE_LENS_VIEW_TYPE)
        .find((candidate) => candidate.getRoot() === this.app.workspace.rootSplit);
      if (existing) return existing;
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({
        type: GIT_PROVENANCE_LENS_VIEW_TYPE,
        active: true
      });
      return leaf;
    })();
    if (!pending) this.pendingProvenanceLensLeaf = leafPromise;
    let leaf: WorkspaceLeaf;
    try {
      leaf = await leafPromise;
    } finally {
      if (this.pendingProvenanceLensLeaf === leafPromise) {
        this.pendingProvenanceLensLeaf = null;
      }
    }
    if (this.isUnloading) {
      leaf.detach();
      return;
    }
    if (generation !== this.provenanceLensOpenGeneration) return;
    await this.app.workspace.revealLeaf(leaf);
    if (generation !== this.provenanceLensOpenGeneration || this.isUnloading) return;
    if (leaf.view instanceof GitProvenanceLensView) await leaf.view.setFile(file);
  }

  async openKnowledgeGraphTimeMachine(file: TFile): Promise<void> {
    if (this.isUnloading || file.extension !== "md") return;
    const generation = ++this.knowledgeGraphOpenGeneration;
    const pending = this.pendingKnowledgeGraphLeaf;
    const leafPromise = pending ?? (async () => {
      const existing = this.app.workspace
        .getLeavesOfType(GIT_KNOWLEDGE_GRAPH_VIEW_TYPE)
        .find((candidate) => candidate.getRoot() === this.app.workspace.rootSplit);
      if (existing) return existing;
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({
        type: GIT_KNOWLEDGE_GRAPH_VIEW_TYPE,
        active: true
      });
      return leaf;
    })();
    if (!pending) this.pendingKnowledgeGraphLeaf = leafPromise;
    let leaf: WorkspaceLeaf;
    try {
      leaf = await leafPromise;
    } finally {
      if (this.pendingKnowledgeGraphLeaf === leafPromise) {
        this.pendingKnowledgeGraphLeaf = null;
      }
    }
    if (generation !== this.knowledgeGraphOpenGeneration || this.isUnloading) return;
    await this.app.workspace.revealLeaf(leaf);
    if (generation !== this.knowledgeGraphOpenGeneration || this.isUnloading) return;
    if (leaf.view instanceof GitKnowledgeGraphView) await leaf.view.setFile(file);
  }

  async loadKnowledgeGraphTimeline(
    file: TFile,
    signal?: AbortSignal
  ): Promise<KnowledgeGraphTimeline> {
    const history = await this.gitClient.loadFileHistory(
      file,
      GRAPH_TIME_MACHINE_MAX_VERSIONS
    );
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const commits = [...history.commits].reverse();
    const versions = new Array<KnowledgeGraphVersion>(commits.length);
    const batchSize = 4;
    for (let start = 0; start < commits.length; start += batchSize) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const batch = commits.slice(start, start + batchSize);
      const materialized = await Promise.all(batch.map(async (commit) => {
        try {
          const content = await this.gitClient.getFileContent(
            history.context.repositoryRoot,
            commit.hash,
            commit.historicalPath
          );
          if (
            new TextEncoder().encode(content).byteLength
            > GRAPH_TIME_MACHINE_MAX_CONTENT_BYTES
          ) {
            return {
              id: commit.hash,
              label: commit.subject || commit.shortHash,
              capturedAt: commit.authoredAt,
              reference: { kind: "commit" as const, commit },
              availability: "too-large" as const,
              warning: tr("该版本超过 2 MB 关系分析上限。", "This version is over the 2 MB limit for link analysis.")
            };
          }
          return {
            id: commit.hash,
            label: commit.subject || commit.shortHash,
            capturedAt: commit.authoredAt,
            reference: { kind: "commit" as const, commit },
            availability: "ready" as const,
            content
          };
        } catch (error) {
          return {
            id: commit.hash,
            label: commit.subject || commit.shortHash,
            capturedAt: commit.authoredAt,
            reference: { kind: "commit" as const, commit },
            availability: "unavailable" as const,
            warning: error instanceof Error ? error.message : String(error)
          };
        }
      }));
      materialized.forEach((version, offset) => {
        versions[start + offset] = version;
      });
    }
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const currentContent = await this.app.vault.read(file);
    versions.push({
      id: `working:${contentFingerprint(currentContent)}`,
      label: tr("当前工作区", "Working copy"),
      capturedAt: new Date(file.stat.mtime).toISOString(),
      reference: { kind: "working", label: tr("当前工作区", "Working copy") },
      availability: "ready",
      content: currentContent
    });
    return buildKnowledgeGraphTimeline(versions);
  }

  async openHistorySources(file: TFile): Promise<void> {
    const generation = ++this.historySourceOpenGeneration;
    const pending = this.pendingHistorySourceLeaf;
    const leafPromise = pending ?? (async () => {
      const existing = this.app.workspace
        .getLeavesOfType(GIT_HISTORY_SOURCE_VIEW_TYPE)[0];
      if (existing) return existing;
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({
        type: GIT_HISTORY_SOURCE_VIEW_TYPE,
        active: true
      });
      return leaf;
    })();
    if (!pending) this.pendingHistorySourceLeaf = leafPromise;
    let leaf: WorkspaceLeaf;
    try {
      leaf = await leafPromise;
    } finally {
      if (this.pendingHistorySourceLeaf === leafPromise) {
        this.pendingHistorySourceLeaf = null;
      }
    }
    if (generation !== this.historySourceOpenGeneration || this.isUnloading) return;
    await this.app.workspace.revealLeaf(leaf);
    if (generation !== this.historySourceOpenGeneration || this.isUnloading) return;
    if (leaf.view instanceof GitHistorySourceView) await leaf.view.setFile(file);
  }

  async loadHistorySources(
    file: TFile,
    signal?: AbortSignal
  ): Promise<HistorySourceSnapshot> {
    const currentContent = await this.app.vault.read(file);
    const localStore = new LocalSnapshotStore(this.localSnapshots);
    const adapters: HistorySourceAdapter[] = [
      {
        descriptor: {
          kind: "workspace",
          label: tr("当前工作区", "Working copy"),
          description: tr("当前磁盘上的笔记内容，不是长期历史。", "The note as it is on disk now, not long-term history."),
          access: "direct",
          confidence: "snapshot",
          capabilities: {
            listVersions: true,
            readContent: true,
            compare: false,
            restore: false,
            capture: false,
            delete: false
          },
          boundary: tr("每次刷新都会重新读取；不会把当前内容冒充为已提交版本。", "Read again on every refresh; current content is never passed off as a committed version.")
        },
        async probe(context) {
          return {
            descriptor: this.descriptor,
            available: true,
            status: "ready",
            summary: tr("作为所有比较的当前端点。", "The current end point for every comparison."),
            versions: [{
              id: "current",
              source: "workspace",
              label: tr("当前工作区", "Working copy"),
              capturedAt: context.currentModifiedAt ?? new Date().toISOString(),
              contentFingerprint: contentFingerprint(context.currentContent),
              contentAvailable: true,
              comparisonAvailable: false,
              restoreAvailable: false
            }]
          };
        }
      },
      {
        descriptor: {
          kind: "git",
          label: tr("Git 历史", "Git history"),
          description: tr("仓库中可复核的 commit 版本和路径历史。", "Commit versions and path history in the repository."),
          access: "direct",
          confidence: "exact",
          capabilities: {
            listVersions: true,
            readContent: true,
            compare: true,
            restore: true,
            capture: false,
            delete: false
          },
          retentionLabel: tr("由仓库对象和远端备份决定", "Depends on repository objects and remote backups"),
          boundary: tr("只执行只读 Git 查询；不会 checkout、reset、stash 或写入索引。", "Runs read-only Git queries only; never checks out, resets, stashes or writes the index.")
        },
        probe: async () => {
          const history = await this.gitClient.loadFileHistory(file);
          return {
            descriptor: adapters[1]!.descriptor,
            available: true,
            status: history.commits.length ? "ready" : "empty",
            summary: history.commits.length
              ? tr(`${history.commits.length} 个已读取 commit${history.hasMoreHistory ? "，仍有更早历史" : ""}。`, `${history.commits.length} commits read${history.hasMoreHistory ? ", older history remains" : ""}.`)
              : tr("这篇笔记还没有可读取的 Git commit。", "This note has no readable Git commit yet."),
            versions: history.commits.map((commit) => ({
              id: commit.hash,
              source: "git" as const,
              label: commit.subject || tr("无提交说明", "No commit message"),
              capturedAt: commit.authoredAt,
              detail: commit.shortHash,
              contentAvailable: true,
              comparisonAvailable: true,
              restoreAvailable: true,
              sourceReference: commit.hash
            }))
          };
        }
      },
      {
        descriptor: {
          kind: "local-snapshot",
          label: tr("插件本地快照", "Plugin local snapshots"),
          description: tr("手动保存的当前笔记副本，独立于 Git commit。", "Copies of the note you saved by hand, separate from Git commits."),
          access: "direct",
          confidence: "snapshot",
          capabilities: {
            listVersions: true,
            readContent: true,
            compare: true,
            restore: true,
            capture: true,
            delete: true
          },
          retentionLabel: tr("每篇最多 12 个，总计最多 96 个 / 12 MB", "Up to 12 per note, 96 in total / 12 MB"),
          boundary: tr("仅保存在插件本地数据中；不会生成 backup 笔记或污染 Vault 最新版本判断。", "Kept only in plugin data; no backup notes are created and the vault's latest version is untouched.")
        },
        async probe() {
          const records = localStore.list(file.path);
          return {
            descriptor: this.descriptor,
            available: true,
            status: records.length ? "ready" : "empty",
            summary: records.length
              ? tr(`${records.length} 个手动快照。相同内容不会重复保存。`, `${records.length} manual snapshots. Identical content is saved once.`)
              : tr("还没有手动快照。", "No manual snapshots yet."),
            versions: records.map((record) => ({
              id: record.id,
              source: "local-snapshot" as const,
              label: record.label,
              capturedAt: record.capturedAt,
              detail: tr("本地快照", "Local snapshots"),
              contentFingerprint: record.contentFingerprint,
              contentAvailable: true,
              comparisonAvailable: true,
              restoreAvailable: true,
              sourceReference: record.id
            }))
          };
        }
      }
    ];
    for (const descriptor of [
      {
        kind: "file-recovery" as const,
        label: "File Recovery",
        description: tr("Obsidian 核心插件维护的本地恢复快照。", "Local recovery snapshots kept by the Obsidian core plugin."),
        boundary: tr("插件不读取 File Recovery 的私有存储；请在 Obsidian 设置 → 文件恢复中查看和恢复。", "The plugin does not read File Recovery's private storage; view and restore in Obsidian Settings → File recovery.")
      },
      {
        kind: "sync" as const,
        label: "Obsidian Sync",
        description: tr("Obsidian Sync 保存的云端版本历史。", "Cloud version history kept by Obsidian Sync."),
        boundary: tr("插件不读取账号或 Sync 私有数据；请在文件菜单的版本历史或 Sync 历史中查看。", "The plugin does not read your account or Sync data; use version history in the file menu or Sync history.")
      }
    ]) {
      const sourceDescriptor: HistorySourceAdapter["descriptor"] = {
        ...descriptor,
        access: "handoff",
        confidence: "provider-managed",
        capabilities: {
          listVersions: false,
          readContent: false,
          compare: false,
          restore: false,
          capture: false,
          delete: false
        },
        retentionLabel: descriptor.kind === "sync"
          ? tr("由当前 Sync 套餐决定", "Depends on your Sync plan")
          : tr("由 File Recovery 设置决定", "Depends on File Recovery settings")
      };
      adapters.push({
        descriptor: sourceDescriptor,
        async probe() {
          return providerHandoffProbe(
            sourceDescriptor,
            true,
            tr("使用 Obsidian 原生入口查看；这里不显示未读取的版本数量。", "Open with Obsidian's own entry; unread version counts are not shown here.")
          );
        }
      });
    }
    return new HistorySourceBus(adapters).inspect({
      filePath: file.path,
      fileName: file.basename,
      currentContent,
      currentModifiedAt: new Date(file.stat.mtime).toISOString()
    }, signal);
  }

  captureLocalSnapshot(
    file: TFile,
    label?: string
  ): Promise<{ record: LocalHistorySnapshot; created: boolean }> {
    return this.mutateLocalSnapshots(async (store) => {
      const content = await this.app.vault.read(file);
      return store.capture({
        filePath: file.path,
        content,
        ...(label ? { label } : {}),
        sourceModifiedAt: new Date(file.stat.mtime).toISOString()
      });
    });
  }

  deleteLocalSnapshot(id: string): Promise<boolean> {
    return this.mutateLocalSnapshots((store) => Boolean(store.remove(id)));
  }

  async openHistorySourceVersion(
    file: TFile,
    version: HistorySourceVersion
  ): Promise<void> {
    if (version.source === "git") {
      const history = await this.gitClient.loadFileHistory(file);
      const commit = history.commits.find(
        (candidate) => candidate.hash === version.sourceReference
      );
      if (!commit) throw new Error(tr("这个 Git 版本已不在当前读取窗口，请刷新后重试。", "This Git version is outside the loaded range. Refresh and try again."));
      await this.openDetail({
        filePath: file.path,
        repositoryRoot: history.context.repositoryRoot,
        base: { kind: "commit", commit },
        target: { kind: "working", label: tr("当前工作区", "Working copy") }
      });
      return;
    }
    if (version.source !== "local-snapshot") {
      throw new Error(tr("这个来源需要在原生界面中查看。", "This source is viewed in Obsidian's own interface."));
    }
    const record = this.localSnapshots[
      version.sourceReference ?? version.id.replace(/^local-snapshot:/u, "")
    ];
    if (!record || record.filePath !== file.path) {
      throw new Error(tr("本地快照已被删除或不属于当前笔记。", "The local snapshot was deleted or belongs to another note."));
    }
    const context = await this.gitClient.resolveFileContext(file);
    const pseudoHash = Array.from(record.id)
      .map((character) => character.charCodeAt(0).toString(16).padStart(2, "0"))
      .join("")
      .padEnd(40, "0")
      .slice(0, 40);
    const commit: GitCommitVersion = {
      hash: pseudoHash,
      shortHash: tr("本地", "Local"),
      authorName: "",
      authorEmail: "",
      authoredAt: record.capturedAt,
      subject: tr(`本地快照 · ${record.label}`, `Local snapshot · ${record.label}`),
      historicalPath: context.repositoryRelativePath,
      changeType: "M",
      addedLines: 0,
      deletedLines: 0,
      trailers: {}
    };
    await this.openDetail({
      filePath: file.path,
      repositoryRoot: context.repositoryRoot,
      base: { kind: "commit", commit },
      target: { kind: "working", label: tr("当前工作区", "Working copy") },
      initialMode: "unified",
      allowRecoveryCollection: true,
      recoverySourceOverride: {
        versionKey: `local-snapshot:${record.id}`,
        label: tr(`本地快照 · ${record.label}`, `Local snapshot · ${record.label}`),
        historicalPath: context.repositoryRelativePath,
        authoredAt: record.capturedAt,
        subject: record.label
      },
      baseContentOverride: record.content
    });
  }

  async activateWorkspaceReview(): Promise<void> {
    let leaf = this.app.workspace.getLeavesOfType(GIT_WORKSPACE_REVIEW_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf(true);
      await leaf.setViewState({ type: GIT_WORKSPACE_REVIEW_VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    if (leaf.view instanceof GitWorkspaceReviewView) await leaf.view.refresh();
  }

  async openDetail(request: DetailRequest, options: { restore?: boolean } = {}): Promise<void> {
    const generation = ++this.detailOpenGeneration;
    const leaf = await this.ensureDetailLeaf();
    if (generation !== this.detailOpenGeneration) return;

    await this.app.workspace.revealLeaf(leaf);
    if (generation !== this.detailOpenGeneration) return;

    if (leaf.view instanceof GitHistoryDetailView) {
      await leaf.view.setRequest(request);
      if (options.restore && generation === this.detailOpenGeneration) leaf.view.startFullRestore();
    }
  }

  private async ensureDetailLeaf(): Promise<WorkspaceLeaf> {
    const pendingLeaf = this.pendingDetailLeaf;
    if (pendingLeaf) return pendingLeaf;

    const existingLeaf = this.app.workspace
      .getLeavesOfType(GIT_NOTE_HISTORY_DETAIL_VIEW_TYPE)[0];
    if (existingLeaf) return existingLeaf;

    const leafPromise = (async (): Promise<WorkspaceLeaf> => {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: GIT_NOTE_HISTORY_DETAIL_VIEW_TYPE, active: true });
      return leaf;
    })();
    this.pendingDetailLeaf = leafPromise;
    try {
      return await leafPromise;
    } finally {
      if (this.pendingDetailLeaf === leafPromise) {
        this.pendingDetailLeaf = null;
      }
    }
  }

  async openWorkEvent(request: WorkEventRequest): Promise<void> {
    const generation = ++this.workEventOpenGeneration;
    const leaf = await this.ensureWorkEventLeaf();
    if (generation !== this.workEventOpenGeneration) return;

    await this.app.workspace.revealLeaf(leaf);
    if (generation !== this.workEventOpenGeneration) return;

    if (leaf.view instanceof GitWorkEventView) {
      await leaf.view.setRequest(request);
    }
  }

  private async ensureWorkEventLeaf(): Promise<WorkspaceLeaf> {
    const pendingLeaf = this.pendingWorkEventLeaf;
    if (pendingLeaf) return pendingLeaf;

    const existingLeaf = this.app.workspace
      .getLeavesOfType(GIT_WORK_EVENT_VIEW_TYPE)
      .find((candidate) => candidate.getRoot() === this.app.workspace.rootSplit);
    if (existingLeaf) return existingLeaf;

    const leafPromise = (async (): Promise<WorkspaceLeaf> => {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: GIT_WORK_EVENT_VIEW_TYPE, active: true });
      return leaf;
    })();
    this.pendingWorkEventLeaf = leafPromise;
    try {
      return await leafPromise;
    } finally {
      if (this.pendingWorkEventLeaf === leafPromise) {
        this.pendingWorkEventLeaf = null;
      }
    }
  }

  openKnowledgeTraceSetup(
    file: TFile,
    selectedText = ""
  ): void {
    if (this.isUnloading) return;
    const generation = ++this.knowledgeTraceOpenGeneration;
    const initialValue = selectedText.trim()
      ? {
          assertion: {
            kind: "text" as const,
            operator: "contains" as const,
            expected: selectedText,
            caseSensitive: false,
            normalizeLineEndings: true
          }
        }
      : undefined;
    new KnowledgeTraceSetupModal(this.app, {
      filePath: file.path,
      ...(initialValue ? { initialValue } : {}),
      onSubmit: (setup) => {
        if (
          this.isUnloading
          || generation !== this.knowledgeTraceOpenGeneration
        ) return;
        void this.openKnowledgeTrace(setup);
      }
    }).open();
  }

  async openKnowledgeTrace(setup: KnowledgeTraceSetupValue): Promise<void> {
    if (this.isUnloading) return;
    const generation = ++this.knowledgeTraceOpenGeneration;
    const leaf = await this.ensureKnowledgeTraceLeaf();
    if (!leaf) return;
    if (this.isUnloading) {
      leaf.detach();
      return;
    }
    if (
      generation !== this.knowledgeTraceOpenGeneration
    ) return;

    await this.app.workspace.revealLeaf(leaf);
    if (
      this.isUnloading
      || generation !== this.knowledgeTraceOpenGeneration
    ) return;

    if (leaf.view instanceof GitKnowledgeTraceView) {
      await leaf.view.setRequest(setup);
    }
  }

  private async ensureKnowledgeTraceLeaf(): Promise<WorkspaceLeaf | null> {
    if (this.isUnloading) return null;
    const pendingLeaf = this.pendingKnowledgeTraceLeaf;
    if (pendingLeaf) return pendingLeaf;

    const existingLeaf = this.app.workspace
      .getLeavesOfType(GIT_KNOWLEDGE_TRACE_VIEW_TYPE)
      .find((candidate) => candidate.getRoot() === this.app.workspace.rootSplit);
    if (existingLeaf) return existingLeaf;

    const leafPromise = (async (): Promise<WorkspaceLeaf> => {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({
        type: GIT_KNOWLEDGE_TRACE_VIEW_TYPE,
        active: true
      });
      return leaf;
    })();
    this.pendingKnowledgeTraceLeaf = leafPromise;
    try {
      return await leafPromise;
    } finally {
      if (this.pendingKnowledgeTraceLeaf === leafPromise) {
        this.pendingKnowledgeTraceLeaf = null;
      }
    }
  }

  async openRecoveryBasket(file: TFile): Promise<void> {
    if (this.isUnloading || file.extension !== "md") return;
    const generation = ++this.recoveryBasketOpenGeneration;
    const leaf = await this.ensureRecoveryBasketLeaf();
    if (!leaf || this.isUnloading) {
      leaf?.detach();
      return;
    }
    if (generation !== this.recoveryBasketOpenGeneration) return;
    await this.app.workspace.revealLeaf(leaf);
    if (
      this.isUnloading
      || generation !== this.recoveryBasketOpenGeneration
    ) return;
    if (leaf.view instanceof GitRecoveryBasketView) {
      await leaf.view.setFile(file);
    }
  }

  private async ensureRecoveryBasketLeaf(): Promise<WorkspaceLeaf | null> {
    if (this.isUnloading) return null;
    const pendingLeaf = this.pendingRecoveryBasketLeaf;
    if (pendingLeaf) return pendingLeaf;
    const existing = this.app.workspace
      .getLeavesOfType(GIT_RECOVERY_BASKET_VIEW_TYPE)
      .find((candidate) => candidate.getRoot() === this.app.workspace.rootSplit);
    if (existing) return existing;
    const leafPromise = (async (): Promise<WorkspaceLeaf> => {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({
        type: GIT_RECOVERY_BASKET_VIEW_TYPE,
        active: true
      });
      return leaf;
    })();
    this.pendingRecoveryBasketLeaf = leafPromise;
    try {
      return await leafPromise;
    } finally {
      if (this.pendingRecoveryBasketLeaf === leafPromise) {
        this.pendingRecoveryBasketLeaf = null;
      }
    }
  }

  async openHistoricalSandboxManager(): Promise<void> {
    if (this.isUnloading) return;
    const generation = ++this.historicalSandboxOpenGeneration;
    const leaf = await this.ensureHistoricalSandboxLeaf();
    if (!leaf || this.isUnloading) {
      leaf?.detach();
      return;
    }
    if (generation !== this.historicalSandboxOpenGeneration) return;
    await this.app.workspace.revealLeaf(leaf);
    if (
      this.isUnloading
      || generation !== this.historicalSandboxOpenGeneration
    ) return;
    if (leaf.view instanceof GitHistoricalSandboxView) {
      await leaf.view.refresh();
    }
  }

  private async ensureHistoricalSandboxLeaf(): Promise<WorkspaceLeaf | null> {
    if (this.isUnloading) return null;
    const pending = this.pendingHistoricalSandboxLeaf;
    if (pending) return pending;
    const existing = this.app.workspace
      .getLeavesOfType(GIT_HISTORICAL_SANDBOX_VIEW_TYPE)
      .find((candidate) => candidate.getRoot() === this.app.workspace.rootSplit);
    if (existing) return existing;
    const leafPromise = (async (): Promise<WorkspaceLeaf> => {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({
        type: GIT_HISTORICAL_SANDBOX_VIEW_TYPE,
        active: true
      });
      return leaf;
    })();
    this.pendingHistoricalSandboxLeaf = leafPromise;
    try {
      return await leafPromise;
    } finally {
      if (this.pendingHistoricalSandboxLeaf === leafPromise) {
        this.pendingHistoricalSandboxLeaf = null;
      }
    }
  }

  async createHistoricalSandbox(
    context: GitRepositoryContext,
    commit: GitCommitVersion
  ): Promise<HistoricalSandboxRecord> {
    const key = `${context.repositoryRoot}\u0000${commit.hash}`;
    const pending = this.pendingHistoricalSandboxCreates.get(key);
    if (pending) return pending;
    const operation = this.createHistoricalSandboxOnce(context, commit);
    this.pendingHistoricalSandboxCreates.set(key, operation);
    try {
      return await operation;
    } finally {
      if (this.pendingHistoricalSandboxCreates.get(key) === operation) {
        this.pendingHistoricalSandboxCreates.delete(key);
      }
    }
  }

  private async createHistoricalSandboxOnce(
    context: GitRepositoryContext,
    commit: GitCommitVersion
  ): Promise<HistoricalSandboxRecord> {
    const existing = Object.values(this.historicalSandboxes).find(
      (record) =>
        record.lifecycle === "active"
        && record.source.repositoryRoot === context.repositoryRoot
        && record.source.commitHash === commit.hash
    );
    if (existing) {
      await this.openHistoricalSandboxManager();
      return clonePlainData(existing);
    }
    const records = Object.values(this.historicalSandboxes);
    if (
      records.filter((record) => record.lifecycle === "active").length
      >= MAX_ACTIVE_HISTORICAL_SANDBOXES
    ) {
      throw new Error(
        tr(`同时最多保留 ${MAX_ACTIVE_HISTORICAL_SANDBOXES} 个使用中的历史沙盒；请先归档或删除一个。`, `At most ${MAX_ACTIVE_HISTORICAL_SANDBOXES} sandboxes can be in use at once; archive or delete one first.`)
      );
    }
    if (records.length >= MAX_TOTAL_HISTORICAL_SANDBOXES) {
      throw new Error(
        tr(`最多管理 ${MAX_TOTAL_HISTORICAL_SANDBOXES} 个历史沙盒；请先删除不再需要的沙盒。`, `At most ${MAX_TOTAL_HISTORICAL_SANDBOXES} sandboxes can be managed; delete ones you no longer need.`)
      );
    }
    const record = await this.historicalSandboxManager.createCapsule({
      repositoryRoot: context.repositoryRoot,
      vaultRoot: context.vaultRoot,
      commitHash: commit.hash,
      shortHash: commit.shortHash,
      commitSubject: commit.subject,
      commitAuthoredAt: commit.authoredAt,
      anchorRepositoryPath: commit.historicalPath
    });
    if (this.isUnloading) {
      await this.historicalSandboxManager.remove(record).catch(() => undefined);
      throw new Error(tr("插件正在卸载，已取消创建历史沙盒。", "The plugin is unloading; sandbox creation was cancelled."));
    }
    try {
      await this.mutateHistoricalSandboxes((records) => {
        records[record.id] = clonePlainData(record);
      });
    } catch (error) {
      await this.historicalSandboxManager.remove(record).catch(() => undefined);
      throw error;
    }
    await this.openHistoricalSandboxManager();
    return clonePlainData(record);
  }

  getHistoricalSandboxes(): HistoricalSandboxRecord[] {
    return Object.values(this.historicalSandboxes)
      .map((record) => clonePlainData(record))
      .sort((left, right) =>
        right.updatedAt.localeCompare(left.updatedAt)
        || right.createdAt.localeCompare(left.createdAt)
      );
  }

  async inspectHistoricalSandboxes(): Promise<HistoricalSandboxInspection[]> {
    const records = this.getHistoricalSandboxes();
    return Promise.all(
      records.map((record) => this.historicalSandboxManager.inspect(record))
    );
  }

  async upgradeHistoricalSandbox(id: string): Promise<HistoricalSandboxRecord> {
    const record = this.requireHistoricalSandbox(id);
    const next = await this.historicalSandboxManager.upgradeToEditable(record);
    try {
      await this.mutateHistoricalSandboxes((records) => {
        records[id] = clonePlainData(next);
      });
    } catch (error) {
      await this.historicalSandboxManager.downgradeToCapsule(next)
        .catch(() => undefined);
      throw error;
    }
    return clonePlainData(next);
  }

  async setHistoricalSandboxArchived(
    id: string,
    archived: boolean
  ): Promise<HistoricalSandboxRecord> {
    const record = this.requireHistoricalSandbox(id);
    const next = await this.historicalSandboxManager.setArchived(record, archived);
    try {
      await this.mutateHistoricalSandboxes((records) => {
        records[id] = clonePlainData(next);
      });
    } catch (error) {
      await this.historicalSandboxManager.setArchived(next, !archived)
        .catch(() => undefined);
      throw error;
    }
    return clonePlainData(next);
  }

  async exportHistoricalSandboxPatch(
    id: string
  ): Promise<HistoricalSandboxPatchExport> {
    return this.historicalSandboxManager.exportPatch(
      this.requireHistoricalSandbox(id)
    );
  }

  async openHistoricalSandboxFileComparison(
    id: string,
    repositoryPath: string
  ): Promise<void> {
    const record = this.requireHistoricalSandbox(id);
    const inspection = await this.historicalSandboxManager.inspect(record);
    if (inspection.availability !== "ready") {
      throw new Error(tr("沙盒状态异常，不能读取实验文件。", "The sandbox is in an unexpected state; its files cannot be read."));
    }
    if (!inspection.changedPaths.includes(repositoryPath)) {
      throw new Error(tr("这个文件不在沙盒的已跟踪改动中。", "This file is not among the sandbox's tracked changes."));
    }
    const vaultPath = this.sandboxRepositoryPathToVaultPath(
      record,
      repositoryPath
    );
    if (!vaultPath.toLocaleLowerCase().endsWith(".md")) {
      throw new Error(tr("恢复篮子目前只接收 Markdown 文件。", "The recovery basket only takes Markdown files for now."));
    }
    const file = this.app.vault.getFileByPath(vaultPath);
    if (!file || file.extension !== "md") {
      throw new Error(tr("当前 Vault 中没有对应笔记；若它是新文件，请使用“复制到当前 Vault”。", "No matching note in this vault; if it is new, use \"Copy to current vault\"."));
    }
    const [sandbox, currentContent] = await Promise.all([
      this.historicalSandboxManager.readMarkdownFile(record, repositoryPath),
      this.app.vault.read(file)
    ]);
    if (sandbox.content === currentContent) {
      throw new Error(tr("沙盒文件与当前笔记内容相同，无需带回。", "The sandbox file matches the current note; nothing to bring back."));
    }
    const sourceCommit: GitCommitVersion = {
      hash: record.source.commitHash,
      shortHash: record.source.shortHash,
      authorName: "",
      authorEmail: "",
      authoredAt: record.source.commitAuthoredAt || record.createdAt,
      subject: tr(`沙盒实验 · ${record.name}`, `Sandbox experiment · ${record.name}`),
      historicalPath: repositoryPath,
      changeType: "M",
      addedLines: 0,
      deletedLines: 0,
      trailers: {}
    };
    await this.openDetail({
      filePath: file.path,
      repositoryRoot: record.source.repositoryRoot,
      base: { kind: "commit", commit: sourceCommit },
      target: { kind: "working", label: tr("当前工作区", "Working copy") },
      initialMode: "unified",
      readOnly: true,
      allowRecoveryCollection: true,
      recoverySourceOverride: {
        versionKey: `sandbox:${record.id}:${repositoryPath}`,
        label: tr(`沙盒实验 · ${record.name}`, `Sandbox experiment · ${record.name}`),
        commitHash: record.source.commitHash,
        shortHash: record.source.shortHash,
        historicalPath: repositoryPath,
        authoredAt: record.source.commitAuthoredAt,
        subject: record.source.commitSubject
      },
      baseContentOverride: sandbox.content,
      targetContentOverride: currentContent
    });
  }

  async copyHistoricalSandboxNewNote(
    id: string,
    repositoryPath: string
  ): Promise<TFile> {
    const record = this.requireHistoricalSandbox(id);
    const inspection = await this.historicalSandboxManager.inspect(record);
    if (
      inspection.availability !== "ready"
      || !inspection.untrackedPaths.includes(repositoryPath)
    ) {
      throw new Error(tr("这个文件不再是沙盒中的新文件，请刷新后重试。", "This file is no longer new in the sandbox. Refresh and try again."));
    }
    const vaultPath = this.sandboxRepositoryPathToVaultPath(
      record,
      repositoryPath
    );
    if (!vaultPath.toLocaleLowerCase().endsWith(".md")) {
      throw new Error(tr("目前只允许把新的 Markdown 笔记复制回当前 Vault。", "Only new Markdown notes can be copied back to the current vault."));
    }
    if (this.app.vault.getAbstractFileByPath(vaultPath)) {
      throw new Error(tr("当前 Vault 已存在同路径文件，未进行覆盖。", "A file with the same path exists in this vault; nothing was overwritten."));
    }
    const sandbox = await this.historicalSandboxManager.readMarkdownFile(
      record,
      repositoryPath
    );
    const parentPath = vaultPath.split("/").slice(0, -1).join("/");
    if (parentPath) await this.ensureVaultFolder(parentPath);
    if (this.app.vault.getAbstractFileByPath(vaultPath)) {
      throw new Error(tr("创建目录期间目标路径出现了文件，未进行覆盖。", "A file appeared at the target path while creating folders; nothing was overwritten."));
    }
    const file = await this.app.vault.create(vaultPath, sandbox.content);
    await this.app.workspace.getLeaf("tab").openFile(file);
    this.refreshOpenViews();
    return file;
  }

  /** `seen` is what the user was told is in the sandbox; edits made since then are not thrown away. */
  async removeHistoricalSandbox(id: string, seen?: HistoricalSandboxInspection): Promise<void> {
    const record = this.requireHistoricalSandbox(id);
    const inspection = await this.historicalSandboxManager.inspect(record);
    const state = (item: HistoricalSandboxInspection): string =>
      JSON.stringify([item.headHash ?? "", [...item.changedPaths].sort(), [...item.untrackedPaths].sort()]);
    if (seen && inspection.availability !== "missing" && state(seen) !== state(inspection)) {
      throw new Error(tr("沙盒里有新的改动，没有删除。列表已刷新，请看过再决定。", "The sandbox has new edits, so it was not deleted. The list was refreshed; check it before deciding."));
    }
    if (inspection.availability !== "missing") {
      await this.historicalSandboxManager.remove(record);
    }
    await this.mutateHistoricalSandboxes((records) => {
      delete records[id];
    });
  }

  async forgetHistoricalSandboxRecord(id: string): Promise<void> {
    const record = this.requireHistoricalSandbox(id);
    const inspection = await this.historicalSandboxManager.inspect(record);
    if (
      inspection.availability !== "missing"
      && inspection.availability !== "untrusted"
    ) {
      throw new Error(tr("沙盒目录仍可安全管理，不能只移除记录。", "The sandbox folder can still be managed safely; the record cannot be removed alone."));
    }
    await this.mutateHistoricalSandboxes((records) => {
      delete records[id];
    });
  }

  async guideFirstSandboxOpen(
    record: HistoricalSandboxRecord
  ): Promise<void> {
    await navigator.clipboard.writeText(record.vaultPath);
    window.open("obsidian://choose-vault", "_blank");
    new Notice(
      tr("沙盒路径已复制。请在仓库选择器中点“打开本地仓库”，粘贴这个目录；这是 Obsidian 对首次注册文件夹的安全限制。", "Sandbox path copied. In the vault switcher choose \"Open folder as vault\" and paste it; Obsidian requires this the first time a folder is registered."),
      12000
    );
  }

  async openRegisteredSandbox(
    record: HistoricalSandboxRecord
  ): Promise<void> {
    const anchor = record.source.anchorRepositoryPath
      ? path.join(record.rootPath, record.source.anchorRepositoryPath)
      : record.vaultPath;
    const target = path.relative(record.vaultPath, anchor).startsWith("..")
      ? record.vaultPath
      : anchor;
    window.open(
      `obsidian://open?path=${encodeURIComponent(target)}`,
      "_blank"
    );
    const next = await this.historicalSandboxManager.markOpened(record);
    await this.mutateHistoricalSandboxes((records) => {
      records[record.id] = clonePlainData(next);
    });
  }

  private requireHistoricalSandbox(id: string): HistoricalSandboxRecord {
    const record = this.historicalSandboxes[id];
    if (!record) throw new Error(tr("找不到这个历史沙盒记录。", "This historical sandbox record was not found."));
    return clonePlainData(record);
  }

  private sandboxRepositoryPathToVaultPath(
    record: HistoricalSandboxRecord,
    repositoryPath: string
  ): string {
    const normalized = repositoryPath.replace(/\\/gu, "/");
    if (
      !normalized
      || normalized.startsWith("/")
      || normalized === ".."
      || normalized.startsWith("../")
      || normalized.includes("/../")
    ) {
      throw new Error(tr("沙盒文件路径越过了 Vault 边界。", "The sandbox file path leaves the vault."));
    }
    const vaultPrefix = record.vaultRelativePath
      .split(path.sep)
      .join("/")
      .replace(/\/+$/u, "");
    if (!vaultPrefix) return normalized;
    if (!normalized.startsWith(`${vaultPrefix}/`)) {
      throw new Error(tr("这个沙盒文件位于当前 Vault 之外。", "This sandbox file is outside the current vault."));
    }
    return normalized.slice(vaultPrefix.length + 1);
  }

  private async ensureVaultFolder(folderPath: string): Promise<void> {
    const segments = folderPath.split("/").filter(Boolean);
    let current = "";
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (existing instanceof TFolder) continue;
      if (existing) {
        throw new Error(tr(`无法创建目录：${current} 已被同名文件占用。`, `Cannot create folder: a file named ${current} is in the way.`));
      }
      await this.app.vault.createFolder(current);
    }
  }

  private async runKnowledgeTrace(
    setup: KnowledgeTraceSetupValue,
    signal: AbortSignal
  ): Promise<KnowledgeTraceViewRun> {
    const file = this.app.vault.getFileByPath(setup.filePath);
    if (!file || file.extension !== "md") {
      throw new GitCommandError(tr("找不到要追踪的 Markdown 笔记。", "No Markdown note to trace was found."));
    }
    const materialization = await this.knowledgeVersionMaterializer.materialize(
      file,
      {
        maxVersions: setup.maxVersions,
        includeWorking: true,
        signal
      }
    );
    const result = traceKnowledgeBoundary({
      assertion: setup.assertion,
      versions: materialization.samples
    });
    return { setup, materialization, result };
  }

  private async isKnowledgeTraceWorkspaceStale(
    filePath: string,
    snapshot: KnowledgeWorkingSnapshot
  ): Promise<boolean> {
    const file = this.app.vault.getFileByPath(filePath);
    if (!file || file.extension !== "md") return true;
    return this.knowledgeVersionMaterializer.isWorkingSnapshotStale(
      file,
      snapshot
    );
  }

  async openWorkEventFileComparison(
    snapshot: WorkEventSnapshot,
    change: WorkEventFileChange
  ): Promise<void> {
    const file = this.app.vault.getFileByPath(change.vaultPath);
    if (
      !file
      || file.extension !== "md"
      || change.kind !== "markdown"
      || change.status === "A"
      || change.status === "D"
      || change.netUnchanged
      || !snapshot.baseHash
      || !snapshot.headHash
    ) {
      new Notice(tr("这个文件缺少可读取的两端版本，请在工作事件内查看只读预览。", "This file lacks readable versions on both ends; view the read-only preview in the work event."));
      return;
    }
    const targetCommit = snapshot.commits[0];
    const oldestCommit = snapshot.commits.at(-1);
    const baseCommit: GitCommitVersion = {
      hash: snapshot.baseHash,
      shortHash: snapshot.baseHash.slice(0, 7),
      authorName: oldestCommit?.authorName ?? "",
      authorEmail: oldestCommit?.authorEmail ?? "",
      authoredAt: oldestCommit?.committedAt ?? snapshot.startedAt ?? snapshot.endedAt,
      subject: tr("工作事件前", "Before the work event"),
      historicalPath: change.originalRepositoryPath ?? change.repositoryPath,
      changeType: "M",
      addedLines: 0,
      deletedLines: 0,
      trailers: {}
    };
    const target: DetailRequest["target"] = snapshot.source === "working"
      ? { kind: "working", label: workEventSnapshotLabel(snapshot.capturedAt) }
      : {
          kind: "commit",
          commit: {
            hash: snapshot.headHash,
            shortHash: snapshot.headHash.slice(0, 7),
            authorName: targetCommit?.authorName ?? "",
            authorEmail: targetCommit?.authorEmail ?? "",
            authoredAt: targetCommit?.authoredAt ?? snapshot.endedAt,
            subject: targetCommit?.subject ?? tr("工作事件结束", "End of the work event"),
            historicalPath: change.repositoryPath,
            changeType: change.status,
            addedLines: change.addedLines,
            deletedLines: change.deletedLines,
            trailers: {}
          }
        };
    await this.openDetail({
      filePath: file.path,
      repositoryRoot: snapshot.repositoryRoot,
      base: { kind: "commit", commit: baseCommit },
      target,
      initialMode: this.settings.defaultDetailMode,
      readOnly: true,
      ...(change.beforeContent !== undefined
        ? { baseContentOverride: change.beforeContent }
        : {}),
      ...(change.afterContent !== undefined
        ? { targetContentOverride: change.afterContent }
        : {})
    });
  }

  async activateConflictResolver(file: TFile | null): Promise<void> {
    if (!file || file.extension !== "md") {
      new Notice(tr("请先打开一篇存在 Git 冲突的 Markdown 笔记。", "Open a Markdown note with a Git conflict first."));
      return;
    }
    let leaf = this.app.workspace.getLeavesOfType(GIT_CONFLICT_RESOLVER_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: GIT_CONFLICT_RESOLVER_VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    if (leaf.view instanceof GitConflictResolverView) await leaf.view.setFile(file);
  }

  async openFileAtLine(file: TFile, line: number, leaf: WorkspaceLeaf = this.app.workspace.getLeaf(false)): Promise<void> {
    await leaf.openFile(file);
    if (leaf.view instanceof MarkdownView) {
      const targetLine = Math.max(0, Math.min(line, leaf.view.editor.lineCount() - 1));
      leaf.view.editor.setCursor({ line: targetLine, ch: 0 });
      leaf.view.editor.scrollIntoView({
        from: { line: targetLine, ch: 0 },
        to: { line: targetLine, ch: leaf.view.editor.getLine(targetLine).length }
      }, true);
      leaf.view.editor.focus();
    }
  }

  async activateHistoryView(file: TFile | null, options: { focus?: boolean } = {}): Promise<void> {
    let leaf: WorkspaceLeaf | undefined = this.app.workspace.getLeavesOfType(
      GIT_NOTE_HISTORY_VIEW_TYPE
    )[0];

    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf(true);
      await leaf.setViewState({ type: GIT_NOTE_HISTORY_VIEW_TYPE, active: true });
    }

    await this.app.workspace.revealLeaf(leaf);
    if (file?.extension === "md" && leaf.view instanceof GitNoteHistoryView) {
      await leaf.view.setFile(file);
    }
    // Asked for by name (command, status bar): the keyboard goes to the timeline, so J/K and
    // the arrows move through versions instead of the note.
    if (options.focus && leaf.view instanceof GitNoteHistoryView) {
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
      const view = leaf.view;
      window.setTimeout(() => view.focusTimeline(), 0);
    }
  }

  async activateHistoryInMain(file: TFile | null): Promise<void> {
    if (!file || file.extension !== "md") {
      new Notice(tr("请先打开一篇 Markdown 笔记。", "Open a Markdown note first."));
      return;
    }
    let leaf = this.app.workspace.getLeavesOfType(GIT_NOTE_HISTORY_VIEW_TYPE)
      .find((candidate) => candidate.getRoot() === this.app.workspace.rootSplit);
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: GIT_NOTE_HISTORY_VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    if (leaf.view instanceof GitNoteHistoryView) await leaf.view.setFile(file);
  }

  private setupNoteStatus(): void {
    const el = this.addStatusBarItem();
    el.addClass("git-note-history-status", "mod-clickable");
    el.hide();
    this.noteStatusEl = el;
    this.registerDomEvent(el, "click", () => {
      void this.activateHistoryView(this.app.workspace.getActiveFile(), { focus: true });
    });
    // Opening a note, focusing the window and finishing startup often arrive together;
    // they share one check, and nothing runs Git before the layout is ready.
    this.registerEvent(this.app.workspace.on("file-open", () => this.scheduleNoteStatus(NOTE_STATUS_SETTLE_MS)));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (file === this.app.workspace.getActiveFile()) this.scheduleNoteStatus();
    }));
    // Backups usually commit from outside Obsidian; re-check when the window comes back.
    this.registerDomEvent(window, "focus", () => this.scheduleNoteStatus(NOTE_STATUS_SETTLE_MS));
    this.registerInterval(window.setInterval(() => this.refreshNoteStatus(), 5 * 60_000));
    // Moving or renaming the open note changes what the status bar should say.
    this.registerEvent(this.app.vault.on("rename", (file) => {
      if (file === this.app.workspace.getActiveFile()) this.scheduleNoteStatus();
    }));
    this.app.workspace.onLayoutReady(() => {
      this.scheduleNoteStatus(NOTE_STATUS_SETTLE_MS);
      void this.rehomeReviewStates();
      void this.watchCommits();
    });
  }

  /**
   * Commits made outside this plugin (Obsidian Git, a terminal) do not open a note or focus the
   * window. Git appends a line to logs/HEAD for every commit, checkout and merge, so watching that
   * one file is enough to notice them. Nothing is read until it changes; reads are debounced.
   */
  private async watchCommits(): Promise<void> {
    let repositoryRoot: string;
    try {
      ({ repositoryRoot } = await this.gitClient.resolveRepositoryContext());
    } catch {
      return;
    }
    let gitDir = path.join(repositoryRoot, ".git");
    try {
      if (statSync(gitDir).isFile()) {
        const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, "utf8"))?.[1]?.trim();
        if (!pointer) return;
        gitDir = path.resolve(repositoryRoot, pointer);
      }
    } catch {
      return;
    }
    // Watch folders, not the file: git gc and reflog expire rewrite logs/HEAD as a new file, which a
    // file watch would lose. A repository without commits has no logs/ yet; it is picked up when made.
    let timer: number | null = null;
    const refresh = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        this.refreshOpenViews();
      }, 1000);
    };
    const watchers: FSWatcher[] = [];
    const logsDir = path.join(gitDir, "logs");
    let watchingLogs = false;
    const watchFolder = (folder: string, names: string[]): boolean => {
      try {
        const watcher = watch(folder, { persistent: false }, (_event, name) => {
          const file = typeof name === "string" ? name : "";
          if (!file || names.includes(file)) refresh();
          if (file === "logs" && !watchingLogs && existsSync(logsDir)) watchingLogs = watchFolder(logsDir, ["HEAD"]);
        });
        watcher.on("error", () => watcher.close());
        watchers.push(watcher);
        return true;
      } catch {
        // A file system without watch support keeps the focus and five-minute checks.
        return false;
      }
    };
    if (!watchFolder(gitDir, ["HEAD", "logs"])) return;
    if (existsSync(logsDir)) watchingLogs = watchFolder(logsDir, ["HEAD"]);
    this.register(() => {
      if (timer !== null) window.clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
    });
  }

  /** Review states saved on another computer carry its vault path; move them onto this repository once. */
  private async rehomeReviewStates(): Promise<void> {
    // Only a vault copied from elsewhere has states under a folder that no longer exists.
    const roots = new Set(
      Object.keys(this.fileReviewStates).flatMap((key) => {
        const separatorIndex = key.indexOf(REVIEW_STATE_KEY_SEPARATOR);
        return separatorIndex < 0 ? [] : [key.slice(0, separatorIndex)];
      })
    );
    if (![...roots].some((root) => !existsSync(root))) return;
    let repositoryRoot: string;
    try {
      ({ repositoryRoot } = await this.gitClient.resolveRepositoryContext());
    } catch {
      return;
    }
    await this.mutateReviewData(
      (states) => rehomeMovedRepositoryStates(states, repositoryRoot, (root) => existsSync(root)),
      (changed) => changed
    );
  }

  private scheduleNoteStatus(delayMs = 1500): void {
    if (this.noteStatusTimer) window.clearTimeout(this.noteStatusTimer);
    this.noteStatusTimer = window.setTimeout(() => {
      this.noteStatusTimer = null;
      this.refreshNoteStatus();
    }, delayMs);
  }

  refreshNoteStatus(): void {
    const el = this.noteStatusEl;
    if (!el) return;
    const generation = ++this.noteStatusGeneration;
    // The layout-ready callback asks again; until then startup is left alone.
    if (!this.app.workspace.layoutReady) return;
    const file = this.app.workspace.getActiveFile();
    if (!this.settings.showStatusBar || !file || file.extension !== "md") {
      el.hide();
      return;
    }
    void (async () => {
      try {
        const note = await this.gitClient.loadNoteStatus(file);
        if (generation !== this.noteStatusGeneration || this.isUnloading) return;
        this.renderNoteStatus(el, note.lastCommit, note.status, note.workingRename);
      } catch {
        // No repository or Git missing: the status bar simply stays quiet.
        if (generation === this.noteStatusGeneration) el.hide();
      }
    })();
  }

  private renderNoteStatus(
    el: HTMLElement,
    lastCommit: GitCommitVersion | null,
    status: { staged: boolean; unstaged: boolean; untracked: boolean; conflicted: boolean },
    rename?: GitNoteStatus["workingRename"]
  ): void {
    const chinese = isChineseInterface();
    el.empty();
    el.show();
    setIcon(el.createSpan({ cls: "git-note-history-status-icon" }), "history");
    const dirty = status.staged || status.unstaged;
    let text: string;
    let tooltip: string;
    if (status.conflicted) {
      text = tr("有冲突", "conflict");
      tooltip = tr("这篇笔记有 Git 合并冲突。点击打开时间线。", "This note has a Git merge conflict. Click to open the timeline.");
    } else if (lastCommit && rename) {
      const similar = rename.similarity !== undefined && rename.kind === "similar-unstaged"
        ? tr(`（内容有改动，相似度 ${Math.round(rename.similarity * 100)}%）`, ` (edited since; ${Math.round(rename.similarity * 100)}% alike)`)
        : "";
      text = formatTimeAgo(lastCommit.authoredAt, Date.now(), chinese);
      tooltip = tr(
        `已改名，尚未提交。上次提交在旧路径 ${rename.originalPath}${similar}：${lastCommit.subject || lastCommit.shortHash}\n点击打开时间线。`,
        `Renamed, not committed yet. Last commit at the old path ${rename.originalPath}${similar}: ${lastCommit.subject || lastCommit.shortHash}\nClick to open the timeline.`
      );
    } else if (!lastCommit || status.untracked) {
      text = tr("未纳入 Git", "not in Git");
      tooltip = tr("这篇笔记还没有提交过。", "This note has not been committed yet.");
    } else {
      text = formatTimeAgo(lastCommit.authoredAt, Date.now(), chinese);
      tooltip = `${tr("上次提交", "Last commit")}: ${lastCommit.subject || lastCommit.shortHash} · ${lastCommit.authoredAt.slice(0, 16).replace("T", " ")}`;
      if (dirty) tooltip += `\n${tr("有未提交的修改。", "Has uncommitted edits.")}`;
      tooltip += `\n${tr("点击打开时间线。", "Click to open the timeline.")}`;
    }
    el.createSpan({ cls: "git-note-history-status-text", text });
    if (dirty && !status.conflicted) {
      el.createSpan({ cls: "git-note-history-status-dirty", attr: { "aria-hidden": "true" } });
    }
    el.toggleClass("is-dirty", dirty);
    el.toggleClass("is-conflicted", status.conflicted);
    setTooltip(el, tooltip, { placement: "top" });
  }

  async compareWithLastCommit(file: TFile): Promise<void> {
    try {
      const note = await this.gitClient.loadNoteStatus(file);
      if (!note.lastCommit) {
        new Notice(tr("这篇笔记还没有提交过。", "This note has not been committed yet."));
        return;
      }
      await this.openDetail({
        filePath: file.path,
        repositoryRoot: note.context.repositoryRoot,
        base: { kind: "commit", commit: note.lastCommit },
        target: { kind: "working", label: tr("当前工作区", "Working copy") },
        initialMode: this.settings.defaultDetailMode
      });
      if (!note.status.staged && !note.status.unstaged) {
        new Notice(tr("与上次提交相比没有改动。", "No changes since the last commit."));
      }
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 8000);
    }
  }

  async copyVersionLink(file: TFile, commit: GitCommitVersion): Promise<void> {
    const label = `${file.basename} · ${commit.authoredAt.slice(0, 10)} · ${commit.shortHash}`;
    await navigator.clipboard.writeText(
      buildVersionMarkdownLink(this.app.vault.getName(), file.path, commit.hash, label)
    );
    new Notice(tr("已复制版本链接，可以粘贴到任何笔记里。", "Version link copied. Paste it into any note."));
  }

  private async openVersionLink(params: ObsidianProtocolData): Promise<void> {
    const target = parseVersionLinkParams(params);
    if (!target) {
      new Notice(tr("版本链接不完整。", "This version link is incomplete."));
      return;
    }
    const file = this.app.vault.getFileByPath(normalizePath(target.filePath));
    if (!file) {
      new Notice(tr(`找不到笔记：${target.filePath}`, `Note not found: ${target.filePath}`));
      return;
    }
    try {
      const history = await this.gitClient.loadFileHistory(file, 1000);
      const commit = history.commits.find((item) => item.hash.startsWith(target.commit));
      if (!commit) {
        new Notice(tr(
          "在这篇笔记最近 1000 个提交里没有找到这个版本；笔记可能改过名或历史被改写。",
          "This version is not among the last 1000 commits of the note. It may have been renamed or the history rewritten."
        ), 9000);
        return;
      }
      await this.openDetail({
        filePath: file.path,
        repositoryRoot: history.context.repositoryRoot,
        base: { kind: "commit", commit },
        target: { kind: "working", label: tr("当前工作区", "Working copy") },
        initialMode: this.settings.defaultDetailMode
      });
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 8000);
    }
  }

  private labRibbonIcons: HTMLElement[] = [];

  private showLabRibbon(): void {
    for (const icon of this.labRibbonIcons) icon.toggle(this.settings.showLabTools);
  }

  refreshOpenViews(): void {
    this.showLabRibbon();
    // The status bar shows the same history; it goes stale if only the panels are refreshed.
    this.scheduleNoteStatus(0);
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_NOTE_HISTORY_VIEW_TYPE)) {
      if (leaf.view instanceof GitNoteHistoryView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_NOTE_HISTORY_DETAIL_VIEW_TYPE)) {
      if (leaf.view instanceof GitHistoryDetailView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_WORKSPACE_REVIEW_VIEW_TYPE)) {
      if (leaf.view instanceof GitWorkspaceReviewView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_CONFLICT_RESOLVER_VIEW_TYPE)) {
      if (leaf.view instanceof GitConflictResolverView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_RECOVERY_BASKET_VIEW_TYPE)) {
      if (leaf.view instanceof GitRecoveryBasketView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_HISTORY_SOURCE_VIEW_TYPE)) {
      if (leaf.view instanceof GitHistorySourceView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_KNOWLEDGE_GRAPH_VIEW_TYPE)) {
      if (leaf.view instanceof GitKnowledgeGraphView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_PROVENANCE_LENS_VIEW_TYPE)) {
      if (leaf.view instanceof GitProvenanceLensView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_REVIEW_ANNOTATIONS_VIEW_TYPE)) {
      if (leaf.view instanceof GitReviewAnnotationsView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_HISTORY_HEALTH_VIEW_TYPE)) {
      if (leaf.view instanceof GitHistoryHealthView) void leaf.view.refresh();
    }
  }

  getLocalSnapshotCount(filePath?: string): number {
    return Object.values(this.localSnapshots)
      .filter((snapshot) => !filePath || snapshot.filePath === filePath)
      .length;
  }

  getFileReviewState(context: GitRepositoryContext): FileReviewState {
    return this.getFileReviewStateFrom(this.fileReviewStates, context);
  }

  private getFileReviewStateFrom(
    states: Record<string, FileReviewState>,
    context: GitRepositoryContext
  ): FileReviewState {
    const key = this.reviewStateKey(context);
    const existing = states[key];
    if (existing) return existing;
    const state: FileReviewState = { milestones: {} };
    states[key] = state;
    return state;
  }

  private enqueueDataOperation<T>(operation: () => Promise<T>): Promise<T> {
    const queued = this.dataOperationQueue.then(operation);
    this.dataOperationQueue = queued.then(
      () => undefined,
      () => undefined
    );
    return queued;
  }

  private pluginDataSnapshot(
    fileReviewStates = this.fileReviewStates,
    reviewInboxCheckpoints = this.reviewInboxCheckpoints,
    undoStack = this.undoStack,
    restoreReceipts = this.restoreReceipts,
    recoveryBaskets = this.recoveryBaskets,
    historicalSandboxes = this.historicalSandboxes,
    localSnapshots = this.localSnapshots,
    reviewAnnotations = this.reviewAnnotations
  ): PersistedPluginData {
    if (this.newerDataError) throw new Error(this.newerDataError);
    return {
      schemaVersion: CURRENT_DATA_SCHEMA_VERSION,
      settings: this.settings,
      undoStack,
      restoreReceipts,
      recoveryBaskets,
      historicalSandboxes,
      localSnapshots,
      reviewAnnotations,
      fileReviewStates,
      reviewInboxCheckpoints
    };
  }

  getReviewAnnotations(filePath?: string): ReviewAnnotation[] {
    return Object.values(this.reviewAnnotations)
      .filter((item) => !filePath || item.filePath === filePath)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map(clonePlainData);
  }

  private mutateReviewAnnotations<T>(
    mutation: (records: Record<string, ReviewAnnotation>) => T | Promise<T>,
    shouldPersist: (result: T) => boolean = () => true
  ): Promise<T> {
    return this.enqueueDataOperation(async () => {
      const next = clonePlainData(this.reviewAnnotations);
      const result = await mutation(next);
      if (!shouldPersist(result)) return result;
      await this.saveData(this.pluginDataSnapshot(
        this.fileReviewStates,
        this.reviewInboxCheckpoints,
        this.undoStack,
        this.restoreReceipts,
        this.recoveryBaskets,
        this.historicalSandboxes,
        this.localSnapshots,
        next
      ));
      this.reviewAnnotations = next;
      return result;
    });
  }

  async addWorkingVersionAnnotation(
    file: TFile,
    range?: { startLine: number; endLine: number }
  ): Promise<void> {
    try {
      const [history, content] = await Promise.all([
        this.gitClient.loadFileHistory(file),
        this.app.vault.read(file)
      ]);
      const block = range
        ? findBlockAtLines(content, range.startLine, range.endLine)
        : null;
      if (range && !block) {
        new Notice(tr("没有找到可批注的 Markdown 内容块。", "No Markdown block to annotate was found."));
        return;
      }
      const fingerprint = contentFingerprint(content);
      this.openReviewAnnotationEditor({
        file,
        repositoryRoot: history.context.repositoryRoot,
        historicalPath: history.context.repositoryRelativePath,
        commitHash: `working:${fingerprint}`,
        versionLabel: tr("当前工作区", "Working copy"),
        ...(block ? { block: annotationBlockAnchor(block) } : {})
      });
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 8000);
    }
  }

  async addCommitReviewAnnotation(
    file: TFile,
    commit: GitCommitVersion,
    block?: ReviewAnnotationBlockAnchor
  ): Promise<void> {
    try {
      const context = await this.gitClient.resolveFileContext(file);
      this.openReviewAnnotationEditor({
        file,
        repositoryRoot: context.repositoryRoot,
        historicalPath: commit.historicalPath,
        commitHash: commit.hash,
        versionLabel: `${commit.shortHash} · ${commit.subject}`,
        ...(block ? { block } : {})
      });
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error), 8000);
    }
  }

  private openReviewAnnotationEditor(input: {
    file: TFile;
    repositoryRoot: string;
    historicalPath: string;
    commitHash: string;
    versionLabel: string;
    block?: ReviewAnnotationBlockAnchor;
  }): void {
    const targetDescription = input.block
      ? tr(`${input.versionLabel} · 第 ${input.block.startLine + 1}–${input.block.endLine + 1} 行`, `${input.versionLabel} · lines ${input.block.startLine + 1}–${input.block.endLine + 1}`)
      : tr(`${input.versionLabel} · 整个版本`, `${input.versionLabel} · whole version`);
    new ReviewAnnotationModal(this.app, undefined, targetDescription, async (draft) => {
      if (!draft) return;
      const now = new Date().toISOString();
      const id = `annotation:${(typeof crypto === "undefined" ? undefined : crypto.randomUUID?.())
        ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
      await this.mutateReviewAnnotations((records) => {
        const total = Object.keys(records).length;
        const fileCount = Object.values(records)
          .filter((item) =>
            item.repositoryRoot === input.repositoryRoot
            && item.filePath === input.file.path
          ).length;
        if (total >= MAX_REVIEW_ANNOTATIONS) {
          throw new Error(tr(`批注总数已达到 ${MAX_REVIEW_ANNOTATIONS} 条上限。`, `The total of ${MAX_REVIEW_ANNOTATIONS} annotations has been reached.`));
        }
        if (fileCount >= MAX_REVIEW_ANNOTATIONS_PER_FILE) {
          throw new Error(tr(`这篇笔记的批注已达到 ${MAX_REVIEW_ANNOTATIONS_PER_FILE} 条上限。`, `This note has reached ${MAX_REVIEW_ANNOTATIONS_PER_FILE} annotations.`));
        }
        records[id] = {
          id,
          repositoryRoot: input.repositoryRoot,
          filePath: input.file.path,
          historicalPath: input.historicalPath,
          commitHash: input.commitHash,
          versionLabel: input.versionLabel,
          target: input.block ? "block" : "version",
          ...(input.block ? { block: input.block } : {}),
          comment: draft.comment,
          status: draft.status,
          source: "local",
          createdAt: now,
          updatedAt: now
        };
      });
      new Notice(tr("版本批注已保存。", "Version annotation saved."));
      await this.openReviewAnnotations(input.file);
      this.refreshOpenViews();
    }).open();
  }

  async updateReviewAnnotation(
    id: string,
    value: { comment: string; status: ReviewAnnotationStatus }
  ): Promise<void> {
    await this.mutateReviewAnnotations((records) => {
      const existing = records[id];
      if (!existing) throw new Error(tr("找不到这条版本批注。", "This version annotation was not found."));
      existing.comment = value.comment.trim().slice(0, 4000);
      existing.status = value.status;
      existing.updatedAt = new Date().toISOString();
    });
    this.refreshOpenViews();
  }

  async deleteReviewAnnotation(id: string): Promise<void> {
    await this.mutateReviewAnnotations((records) => {
      delete records[id];
    });
    this.refreshOpenViews();
  }

  async copyAnnotationReviewPackage(file: TFile): Promise<void> {
    const markdown = buildMarkdownReviewPackage(
      file.path,
      this.getReviewAnnotations(file.path)
    );
    await navigator.clipboard.writeText(markdown);
    new Notice(tr("Markdown 审阅包已复制到剪贴板。", "Markdown review pack copied to the clipboard."));
  }

  async syncAnnotationsToGitNotes(file: TFile): Promise<void> {
    const annotations = this.getReviewAnnotations(file.path)
      .filter((item) => !item.commitHash.startsWith("working:"));
    if (annotations.length === 0) {
      new Notice(tr("没有绑定 Git commit 的批注；工作区批注不能写入 Git notes。", "No annotations are tied to a Git commit; working copy annotations cannot be written to Git notes."), 7000);
      return;
    }
    const byCommit = new Map<string, ReviewAnnotation[]>();
    for (const item of annotations) {
      const group = byCommit.get(item.commitHash) ?? [];
      group.push(item);
      byCommit.set(item.commitHash, group);
    }
    let imported = 0;
    for (const [commitHash, localItems] of byCommit) {
      const existing = await this.gitClient.readReviewGitNote(
        localItems[0]!.repositoryRoot,
        commitHash
      );
      const remoteItems = decodeGitNotesReview(existing);
      const merged = new Map<string, ReviewAnnotation>();
      for (const item of [...remoteItems, ...localItems]) {
        const previous = merged.get(item.id);
        if (!previous || item.updatedAt >= previous.updatedAt) merged.set(item.id, item);
      }
      for (const item of remoteItems) {
        if (this.reviewAnnotations[item.id]) continue;
        imported += 1;
        item.source = "git-notes";
        await this.mutateReviewAnnotations((records) => {
          records[item.id] = item;
        });
      }
      await this.gitClient.writeReviewGitNote(
        localItems[0]!.repositoryRoot,
        commitHash,
        encodeGitNotesReview(existing, [...merged.values()])
      );
    }
    new Notice(
      tr(`已写入 ${byCommit.size} 个 commit 的专用 Git notes${imported ? `，并导入 ${imported} 条批注` : ""}。普通 git push 默认不会同步该 ref。`, `Wrote dedicated Git notes for ${byCommit.size} commits${imported ? `, imported ${imported} annotations` : ""}. A plain git push does not sync that ref.`),
      9000
    );
    this.refreshOpenViews();
  }

  private renameReviewAnnotationPath(
    oldPath: string,
    newPath: string,
    includeDescendants: boolean
  ): Promise<boolean> {
    return this.mutateReviewAnnotations((records) => {
      let changed = false;
      for (const item of Object.values(records)) {
        const nextPath = item.filePath === oldPath
          ? newPath
          : includeDescendants && item.filePath.startsWith(`${oldPath}/`)
            ? `${newPath}${item.filePath.slice(oldPath.length)}`
            : item.filePath;
        if (nextPath === item.filePath) continue;
        item.filePath = nextPath;
        changed = true;
      }
      return changed;
    }, (changed) => changed);
  }

  private mutateHistoricalSandboxes<T>(
    mutation: (records: Record<string, HistoricalSandboxRecord>) => T | Promise<T>
  ): Promise<T> {
    return this.enqueueDataOperation(async () => {
      const next = clonePlainData(this.historicalSandboxes);
      const result = await mutation(next);
      await this.saveData(this.pluginDataSnapshot(
        this.fileReviewStates,
        this.reviewInboxCheckpoints,
        this.undoStack,
        this.restoreReceipts,
        this.recoveryBaskets,
        next
      ));
      this.historicalSandboxes = next;
      return result;
    });
  }

  private mutateLocalSnapshots<T>(
    mutation: (
      store: LocalSnapshotStore,
      records: Record<string, LocalHistorySnapshot>
    ) => T | Promise<T>
  ): Promise<T> {
    return this.enqueueDataOperation(async () => {
      const next = clonePlainData(this.localSnapshots);
      const result = await mutation(new LocalSnapshotStore(next), next);
      await this.saveData(this.pluginDataSnapshot(
        this.fileReviewStates,
        this.reviewInboxCheckpoints,
        this.undoStack,
        this.restoreReceipts,
        this.recoveryBaskets,
        this.historicalSandboxes,
        next
      ));
      this.localSnapshots = next;
      return result;
    });
  }

  private renameLocalSnapshotsPath(
    oldPath: string,
    newPath: string,
    includeDescendants: boolean
  ): Promise<boolean> {
    return this.mutateLocalSnapshots((_store, records) => {
      let changed = false;
      for (const record of Object.values(records)) {
        const nextPath = record.filePath === oldPath
          ? newPath
          : includeDescendants && record.filePath.startsWith(`${oldPath}/`)
            ? `${newPath}${record.filePath.slice(oldPath.length)}`
            : record.filePath;
        if (nextPath === record.filePath) continue;
        record.filePath = nextPath;
        changed = true;
      }
      return changed;
    });
  }

  private mutateReviewData<T>(
    mutation: (
      states: Record<string, FileReviewState>,
      checkpoints: Record<string, ReviewInboxCheckpoint>
    ) => T | Promise<T>,
    shouldPersist: (result: T) => boolean = () => true
  ): Promise<T> {
    return this.enqueueDataOperation(async () => {
      const nextStates = clonePlainData(this.fileReviewStates);
      const nextCheckpoints = clonePlainData(this.reviewInboxCheckpoints);
      const result = await mutation(nextStates, nextCheckpoints);
      if (!shouldPersist(result)) return result;
      await this.saveData(this.pluginDataSnapshot(nextStates, nextCheckpoints));
      this.fileReviewStates = nextStates;
      this.reviewInboxCheckpoints = nextCheckpoints;
      return result;
    });
  }

  async setBaseline(context: GitRepositoryContext, commit: GitCommitVersion | null): Promise<void> {
    await this.mutateReviewData((states) => {
      const state = this.getFileReviewStateFrom(states, context);
      if (commit) {
        state.baselineHash = commit.hash;
        state.baselinePath = commit.historicalPath;
      } else {
        delete state.baselineHash;
        delete state.baselinePath;
      }
    });
  }

  async setVersionMilestone(
    context: GitRepositoryContext,
    commit: GitCommitVersion,
    milestoneId: string | null,
    milestone: VersionMilestoneInput | null
  ): Promise<string | null> {
    return this.mutateReviewData((states) => {
      const state = this.getFileReviewStateFrom(states, context);
      const milestones = state.milestones ??= {};
      if (milestone) {
        if (milestone.kind === "review-checkpoint") {
          throw new Error(tr("复查点由复查流程管理，不能手动创建。", "Review points are managed by the review flow and cannot be created by hand."));
        }
        const id = milestoneId
          ?? `milestone:${(typeof crypto === "undefined" ? undefined : crypto.randomUUID?.()) ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
        const existing = milestones[id];
        const createdAt = existing?.createdAt || new Date().toISOString();
        milestones[id] = {
          id,
          label: milestone.label.trim(),
          kind: milestone.kind,
          commitHash: commit.hash,
          historicalPath: commit.historicalPath,
          commitAuthoredAt: commit.authoredAt,
          commitSubject: commit.subject,
          occurredAt: milestone.occurredAt,
          createdAt,
          source: "local-user",
          ...(milestone.note?.trim() ? { note: milestone.note.trim() } : {})
        };
        return id;
      }
      if (milestoneId) delete milestones[milestoneId];
      return null;
    });
  }

  async hydrateVersionMilestones(
    context: GitRepositoryContext,
    commits: readonly GitCommitVersion[]
  ): Promise<boolean> {
    return this.mutateReviewData((states) => {
      const state = this.getFileReviewStateFrom(states, context);
      const milestones = state.milestones ?? {};
      const commitsByHash = new Map(commits.map((commit) => [commit.hash, commit]));
      let changed = false;
      for (const milestone of Object.values(milestones)) {
        const commit = commitsByHash.get(milestone.commitHash);
        if (!commit) continue;
        if (!milestone.historicalPath) {
          milestone.historicalPath = commit.historicalPath;
          changed = true;
        }
        if (!milestone.commitAuthoredAt) {
          milestone.commitAuthoredAt = commit.authoredAt;
          changed = true;
        }
        if (!milestone.commitSubject) {
          milestone.commitSubject = commit.subject;
          changed = true;
        }
      }
      return changed;
    }, (changed) => changed);
  }

  async markReviewed(
    context: GitRepositoryContext,
    commit: GitCommitVersion,
    workingFingerprint?: string
  ): Promise<void> {
    await this.mutateReviewData((states) => {
      const state = this.getFileReviewStateFrom(states, context);
      setReviewCheckpointMilestone(
        state,
        commit,
        new Date().toISOString(),
        workingFingerprint
      );
    });
  }

  getReviewInboxCheckpoint(repositoryRoot: string): ReviewInboxCheckpoint | undefined {
    return this.reviewInboxCheckpoints[repositoryRoot];
  }

  async setReviewInboxCheckpoint(repositoryRoot: string, commitHash: string): Promise<void> {
    await this.mutateReviewData((_states, checkpoints) => {
      if (commitHash) {
        checkpoints[repositoryRoot] = {
          commitHash,
          reviewedAt: new Date().toISOString()
        };
      } else {
        delete checkpoints[repositoryRoot];
      }
    });
  }

  async markInboxItemReviewed(
    context: GitRepositoryContext,
    latestCommit?: ReviewCommitSummary,
    workingFingerprint?: string
  ): Promise<void> {
    await this.mutateReviewData((states) => {
      this.updateInboxItemReviewed(
        context,
        latestCommit,
        workingFingerprint,
        new Date().toISOString(),
        states
      );
    });
  }

  async markInboxItemsReviewed(
    repositoryRoot: string,
    headHash: string,
    items: Array<{
      context: GitRepositoryContext;
      latestCommit?: ReviewCommitSummary;
      workingFingerprint?: string;
    }>
  ): Promise<void> {
    await this.mutateReviewData((states, checkpoints) => {
      const reviewedAt = new Date().toISOString();
      if (headHash) {
        checkpoints[repositoryRoot] = { commitHash: headHash, reviewedAt };
      }
      for (const item of items) {
        this.updateInboxItemReviewed(
          item.context,
          item.latestCommit,
          item.workingFingerprint,
          reviewedAt,
          states
        );
      }
    });
  }

  async snoozeInboxItem(context: GitRepositoryContext, until: string | null): Promise<void> {
    await this.mutateReviewData((states) => {
      const state = this.getFileReviewStateFrom(states, context);
      setReviewInboxItemSnoozed(state, until);
    });
  }

  async clearReviewCheckpoint(context: GitRepositoryContext): Promise<void> {
    await this.mutateReviewData((states) => {
      const state = this.getFileReviewStateFrom(states, context);
      clearReviewCheckpointMilestone(state);
    });
  }

  async rememberDetailMode(file: TFile, mode: DetailMode): Promise<void> {
    try {
      const context = await this.gitClient.resolveFileContext(file);
      await this.mutateReviewData((states) => {
        this.getFileReviewStateFrom(states, context).detailMode = mode;
      });
    } catch {
      // A view preference should never interrupt version review if Git becomes temporarily unavailable.
    }
  }

  async migrateFileReviewState(
    previousContext: GitRepositoryContext,
    nextContext: GitRepositoryContext
  ): Promise<void> {
    await this.mutateReviewData((states) => {
      return migrateReviewStatePath(
        states,
        previousContext,
        nextContext
      );
    }, (changed) => changed);
  }

  private migrateVaultReviewPath(
    oldPath: string,
    newPath: string,
    includeDescendants: boolean
  ): Promise<boolean> {
    return this.mutateReviewData(async (states) => {
      let previousContext: GitRepositoryContext;
      let nextContext: GitRepositoryContext;
      try {
        [previousContext, nextContext] = await Promise.all([
          this.gitClient.resolveVaultPathContext(oldPath),
          this.gitClient.resolveVaultPathContext(newPath)
        ]);
      } catch (error) {
        if (
          error instanceof GitCommandError
          && error.problem === "outside-repo"
        ) return false;
        throw error;
      }
      return migrateReviewStatePath(
        states,
        previousContext,
        nextContext,
        includeDescendants
      );
    }, (changed) => changed);
  }

  private mutateRestoreHistory<T>(
    mutation: (stack: UndoSnapshot[], receipts: RestoreReceipt[]) => T,
    shouldPersist: (result: T) => boolean = () => true
  ): Promise<T> {
    return this.enqueueDataOperation(async () => {
      const nextStack = clonePlainData(this.undoStack);
      const nextReceipts = clonePlainData(this.restoreReceipts);
      const result = mutation(nextStack, nextReceipts);
      if (!shouldPersist(result)) return result;
      await this.saveData(this.pluginDataSnapshot(
        this.fileReviewStates,
        this.reviewInboxCheckpoints,
        nextStack,
        nextReceipts
      ));
      this.undoStack = nextStack;
      this.restoreReceipts = nextReceipts;
      return result;
    });
  }

  getRecoveryBasket(filePath: string): RecoveryBasketState | undefined {
    const basket = this.recoveryBaskets[filePath];
    return basket ? clonePlainData(basket) : undefined;
  }

  getRecoveryBasketCount(filePath?: string): number {
    if (filePath) return this.recoveryBaskets[filePath]?.items.length ?? 0;
    return Object.values(this.recoveryBaskets)
      .reduce((total, basket) => total + basket.items.length, 0);
  }

  async addRecoveryBasketItem(
    file: TFile,
    baselineContent: string,
    item: RecoveryBasketItem
  ): Promise<RecoveryBasketState> {
    const added = await this.mutateRecoveryBaskets((baskets) => {
      const existing = baskets[file.path]
        ?? createRecoveryBasket(file.path, baselineContent);
      const next = appendRecoveryBasketItem(
        existing,
        item,
        baselineContent
      );
      baskets[file.path] = next;
      return clonePlainData(next);
    });
    // A basket page open in another tab shows the new item too.
    for (const leaf of this.app.workspace.getLeavesOfType(GIT_RECOVERY_BASKET_VIEW_TYPE)) {
      if (leaf.view instanceof GitRecoveryBasketView) void leaf.view.refresh();
    }
    return added;
  }

  async removeRecoveryBasketItem(
    filePath: string,
    itemId: string
  ): Promise<boolean> {
    return this.mutateRecoveryBaskets((baskets) => {
      const basket = baskets[filePath];
      if (!basket) return false;
      const nextItems = basket.items.filter((item) => item.id !== itemId);
      if (nextItems.length === basket.items.length) return false;
      if (nextItems.length === 0) {
        delete baskets[filePath];
      } else {
        basket.items = nextItems;
        basket.updatedAt = new Date().toISOString();
      }
      return true;
    }, (changed) => changed);
  }

  async moveRecoveryBasketItem(
    filePath: string,
    itemId: string,
    direction: -1 | 1
  ): Promise<boolean> {
    return this.mutateRecoveryBaskets((baskets) => {
      const basket = baskets[filePath];
      if (!basket) return false;
      const index = basket.items.findIndex((item) => item.id === itemId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= basket.items.length) return false;
      const [item] = basket.items.splice(index, 1);
      if (!item) return false;
      basket.items.splice(target, 0, item);
      basket.updatedAt = new Date().toISOString();
      return true;
    }, (changed) => changed);
  }

  async clearRecoveryBasket(filePath: string): Promise<boolean> {
    return this.mutateRecoveryBaskets((baskets) => {
      if (!baskets[filePath]) return false;
      delete baskets[filePath];
      return true;
    }, (changed) => changed);
  }

  private mutateRecoveryBaskets<T>(
    mutation: (baskets: Record<string, RecoveryBasketState>) => T,
    shouldPersist: (result: T) => boolean = () => true
  ): Promise<T> {
    return this.enqueueDataOperation(async () => {
      const nextBaskets = clonePlainData(this.recoveryBaskets);
      const result = mutation(nextBaskets);
      if (!shouldPersist(result)) return result;
      await this.saveData(this.pluginDataSnapshot(
        this.fileReviewStates,
        this.reviewInboxCheckpoints,
        this.undoStack,
        this.restoreReceipts,
        nextBaskets
      ));
      this.recoveryBaskets = nextBaskets;
      return result;
    });
  }

  private renameRecoveryBasketPath(
    oldPath: string,
    newPath: string,
    includeDescendants: boolean
  ): Promise<boolean> {
    return this.mutateRecoveryBaskets((baskets) => {
      let changed = false;
      const entries = Object.entries(baskets);
      for (const [key, basket] of entries) {
        const nextPath = key === oldPath
          ? newPath
          : includeDescendants && key.startsWith(`${oldPath}/`)
            ? `${newPath}${key.slice(oldPath.length)}`
            : key;
        if (nextPath === key) continue;
        delete baskets[key];
        basket.filePath = nextPath;
        for (const item of basket.items) item.filePath = nextPath;
        baskets[nextPath] = basket;
        changed = true;
      }
      return changed;
    }, (changed) => changed);
  }

  savePluginData(): Promise<void> {
    return this.enqueueDataOperation(async () => {
      await this.saveData(this.pluginDataSnapshot());
    });
  }

  /**
   * Sync brought in data written on another device. Without reading it, the next save from here would
   * write this device's older copy over it.
   */
  async onExternalSettingsChange(): Promise<void> {
    await this.enqueueDataOperation(async () => {
      const rawData: unknown = await this.loadData();
      // Half written or gone for a moment: what is in memory stays, and the finished file is told again.
      if (!isPluginData(rawData)) return;
      const memory = this.deviceRecords();
      try {
        this.applyPluginData(rawData);
      } catch (error) {
        console.error("Git Note History could not read its data after an outside change", error);
        return;
      }
      // Only in memory: writing here would make two devices answer each other for ever. The next save holds it.
      Object.assign(this, mergeDeviceRecords(this.deviceRecords(), memory));
    });
    this.refreshOpenViews();
  }

  private deviceRecords(): DeviceRecords {
    const { undoStack, restoreReceipts, recoveryBaskets, historicalSandboxes, localSnapshots, reviewAnnotations } = this;
    return { undoStack, restoreReceipts, recoveryBaskets, historicalSandboxes, localSnapshots, reviewAnnotations };
  }

  private async loadPluginData(): Promise<void> {
    let read: Awaited<ReturnType<typeof setDataFileAside>> = await readDataFile(() => this.loadData());
    if (read.state === "unreadable") {
      const directory = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
      read = await setDataFileAside(this.app.vault.adapter, directory, new Date().toISOString().slice(0, 10));
    }
    const older = this.applyPluginData(read.state === "ok" ? read.data : null);
    if (read.state === "ok") {
      if (older) await this.savePluginData();
    } else if (read.state === "aside" && read.backup) {
      new Notice(tr(`Git Note History：数据文件读不出来，先用默认设置；原文件已另存为 ${read.backup}。`, `Git Note History: the data file could not be read, so defaults are in use. The original is kept as ${read.backup}.`), 15000);
    } else if (read.state === "unreadable") {
      this.newerDataError = tr("Git Note History：数据文件读不出来，也没能另存一份。为避免盖掉原文件，暂不保存任何更改。", "Git Note History: the data file could not be read or copied. Nothing will be saved, so the original is not overwritten.");
      new Notice(this.newerDataError, 15000);
    }
  }

  /** Puts the file's data in memory; true when it was in an older format and should be saved again. */
  private applyPluginData(rawData: unknown): boolean {
    const previousSchema = rawData && typeof rawData === "object"
      ? (rawData as { schemaVersion?: unknown }).schemaVersion
      : undefined;
    if (
      typeof previousSchema === "number"
      && previousSchema > CURRENT_DATA_SCHEMA_VERSION
    ) {
      const message = tr(`Git Note History 数据来自更新版本（schema ${previousSchema}），v${this.manifest.version} 已停止加载以避免覆盖。`, `Git Note History data comes from a newer version (schema ${previousSchema}); v${this.manifest.version} stopped loading to avoid overwriting it.`);
      this.newerDataError = message;
      new Notice(message, 10000);
      throw new Error(message);
    }
    this.newerDataError = "";
    const data = migratePluginData(rawData);
    const loadedSettings = data?.settings ?? {};
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...loadedSettings,
      reviewExcludedPaths: Array.isArray(loadedSettings.reviewExcludedPaths)
        ? loadedSettings.reviewExcludedPaths
        : DEFAULT_SETTINGS.reviewExcludedPaths,
      historyIgnoredProperties: Array.isArray(loadedSettings.historyIgnoredProperties)
        ? loadedSettings.historyIgnoredProperties
        : DEFAULT_SETTINGS.historyIgnoredProperties,
      historyGeneratedProperties: Array.isArray(loadedSettings.historyGeneratedProperties)
        ? loadedSettings.historyGeneratedProperties
        : DEFAULT_SETTINGS.historyGeneratedProperties,
      look: loadedSettings.look === "journal" ? "journal" : "standard"
    };
    this.undoStack = (data?.undoStack ?? []).map((snapshot, index) => ({
      ...snapshot,
      id: snapshot.id || `legacy-${index}-${snapshot.createdAt}`,
      scope: snapshot.scope ?? "file"
    }));
    this.restoreReceipts = data?.restoreReceipts ?? [];
    this.recoveryBaskets = data?.recoveryBaskets ?? {};
    this.historicalSandboxes = data?.historicalSandboxes ?? {};
    this.localSnapshots = data?.localSnapshots ?? {};
    this.reviewAnnotations = data?.reviewAnnotations ?? {};
    this.fileReviewStates = data.fileReviewStates ?? {};
    this.reviewInboxCheckpoints = data?.reviewInboxCheckpoints ?? {};
    return previousSchema !== CURRENT_DATA_SCHEMA_VERSION;
  }

  private reviewStateKey(context: GitRepositoryContext): string {
    return `${context.repositoryRoot}\u001f${context.repositoryRelativePath}`;
  }

  private updateInboxItemReviewed(
    context: GitRepositoryContext,
    latestCommit?: ReviewCommitSummary,
    workingFingerprint?: string,
    reviewedAt = new Date().toISOString(),
    states = this.fileReviewStates
  ): void {
    const state = this.getFileReviewStateFrom(states, context);
    markReviewInboxItemState(
      state,
      context.repositoryRelativePath,
      latestCommit,
      workingFingerprint,
      reviewedAt
    );
  }
}
