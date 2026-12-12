import type { HistoricalSandboxRecord } from "./sandbox/types";
import type { RecoveryBasketSource } from "./recovery-basket/types";
import type { LocalHistorySnapshot } from "./history-sources/local-snapshots";
import type { ReviewAnnotation } from "./annotations/types";
import type { HistorySignalProfile } from "./health/types";

export interface GitCommitVersion {
  hash: string;
  shortHash: string;
  authorName: string;
  authorEmail: string;
  authoredAt: string;
  subject: string;
  historicalPath: string;
  changeType: string;
  addedLines: number;
  deletedLines: number;
  trailers: Record<string, string>;
  /** Parent commits as Git recorded them; absent when the log was read without them. */
  parentHashes?: string[];
  /** Previous change to this path when identical blobs make the base ambiguous. Null if unresolved. */
  noteParentHash?: string | null;
  /** For a rename or copy, the path at the parent. */
  previousPath?: string;
  /** The note's blob before and after this commit, when the log was read with `--raw` (all zeros: absent). */
  blobBefore?: string;
  blobAfter?: string;
}

export interface GitFileStatus {
  raw: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
}

export interface GitRepositoryContext {
  vaultRoot: string;
  repositoryRoot: string;
  repositoryRelativePath: string;
}

/** Why a note shows no versions; set only when the history is empty. */
export type GitEmptyHistoryReason = "no-commits" | "untracked" | "ignored" | "staged" | "no-history";

export interface GitFileHistory {
  context: GitRepositoryContext;
  branch: string;
  status: GitFileStatus;
  commits: GitCommitVersion[];
  hasMoreHistory: boolean;
  workingTreeStats: GitLineStats;
  emptyReason?: GitEmptyHistoryReason;
  /** `.gitignore:3:*.md` style location of the rule that excludes the note. */
  ignoreRule?: string;
  /** The note was moved or renamed and the rename is not committed yet; history comes from `originalPath`. */
  workingRename?: {
    /** `similar-unstaged`: moved and edited; matched by content as Git would at the next commit. */
    kind: "staged" | "exact-unstaged" | "similar-unstaged";
    currentPath: string;
    originalPath: string;
    /** 0–1 share of content kept, for `similar-unstaged`. */
    similarity?: number;
  };
  /** Why an uncommitted rename could not be matched to an old path. */
  renameWarning?: string;
}

export interface GitNoteStatus {
  context: GitRepositoryContext;
  lastCommit: GitCommitVersion | null;
  status: GitFileStatus;
  /** Set when `lastCommit` comes from the old path of an uncommitted move or rename. */
  workingRename?: GitFileHistory["workingRename"];
}

export interface GitLineStats {
  addedLines: number;
  deletedLines: number;
  binary?: boolean;
}

export interface GitWorkspaceChange extends GitLineStats {
  path: string;
  originalPath?: string;
  indexStatus: string;
  workTreeStatus: string;
  untracked: boolean;
  conflicted: boolean;
}

export interface GitWorkspaceReview {
  context: Omit<GitRepositoryContext, "repositoryRelativePath">;
  branch: string;
  changes: GitWorkspaceChange[];
}

export interface ReviewCommitSummary {
  hash: string;
  shortHash: string;
  authoredAt: string;
  subject: string;
}

export interface GitCommittedChange extends GitLineStats {
  path: string;
  originalPath?: string;
  changeType: string;
  latestCommit?: ReviewCommitSummary;
}

export interface ReviewInboxItem extends GitLineStats {
  path: string;
  vaultPath: string;
  originalPath?: string;
  committedChange?: GitCommittedChange;
  workspaceChange?: GitWorkspaceChange;
  latestCommit?: ReviewCommitSummary;
}

export interface ReviewInboxSnapshot {
  context: Omit<GitRepositoryContext, "repositoryRelativePath">;
  branch: string;
  headHash: string;
  baselineHash?: string;
  baselineValid: boolean;
  items: ReviewInboxItem[];
}

export interface ReviewInboxCheckpoint {
  commitHash: string;
  reviewedAt: string;
}

export type DetailMode = "unified" | "side-by-side" | "rendered" | "preview" | "semantic" | "impact";
export type DensityMode = "compact" | "comfortable";

export interface GitConflictVersions {
  context: GitRepositoryContext;
  ancestor: string;
  ours: string;
  theirs: string;
  working: string;
}

export type VersionMilestoneKind =
  | "sent"
  | "submitted"
  | "confirmed"
  | "exported"
  | "important-draft"
  | "custom"
  | "review-checkpoint";

export interface VersionMilestoneInput {
  label: string;
  kind: VersionMilestoneKind;
  note?: string;
  occurredAt: string;
}

export interface VersionMilestone extends VersionMilestoneInput {
  id: string;
  commitHash: string;
  historicalPath: string;
  commitAuthoredAt: string;
  commitSubject: string;
  createdAt: string;
  source: "local-user" | "legacy-bookmark" | "review-checkpoint";
  workingFingerprint?: string;
}

export interface FileReviewState {
  baselineHash?: string;
  baselinePath?: string;
  milestones?: Record<string, VersionMilestone>;
  reviewCheckpointId?: string;
  detailMode?: DetailMode;
  reviewCheckpoint?: ReviewCheckpoint;
  reviewedWorkingFingerprint?: string;
  reviewedWorkingAt?: string;
  snoozedUntil?: string;
}

export interface ReviewCheckpoint {
  commitHash: string;
  historicalPath: string;
  reviewedAt: string;
  workingFingerprint?: string;
  milestoneId?: string;
}

export interface EffectiveVersionGroup {
  id: string;
  commits: GitCommitVersion[];
  representative: GitCommitVersion;
  oldest: GitCommitVersion;
  addedLines: number;
  deletedLines: number;
  duplicateCount: number;
  whitespaceOnlyCount: number;
  summary: string;
  isMilestone: boolean;
}

export interface GitNoteHistorySettings {
  gitExecutable: string;
  repositoryRoot: string;
  maxCommits: number;
  showAuthorEmail: boolean;
  followActiveNote: boolean;
  defaultDetailMode: DetailMode;
  density: DensityMode;
  ignoreWhitespace: boolean;
  showCommitStats: boolean;
  reviewExcludedPaths: string[];
  sandboxStorageRoot: string;
  historySignalProfile: HistorySignalProfile;
  historyIgnoredProperties: string[];
  historyGeneratedProperties: string[];
  useBlameIgnoreRevs: boolean;
  showLabTools: boolean;
  showStatusBar: boolean;
  /** Month labels in the timeline in Didot italic: the plugin's one signature detail. */
  serifNumbers: boolean;
  /** Look of the panel: the standard one, or the journal look (paper, serif title, figure number). */
  look: "standard" | "journal";
}

export interface UndoSnapshot {
  id: string;
  filePath: string;
  content: string;
  expectedCurrentContent: string;
  createdAt: string;
  label: string;
  sourceLabel?: string;
  scope?: RestoreScope;
}

export type RestoreScope = "file" | "hunk" | "paragraph" | "conflict" | "basket";

export interface RestoreReceipt {
  id: string;
  filePath: string;
  label: string;
  sourceLabel?: string;
  scope: RestoreScope;
  createdAt: string;
  beforeFingerprint: string;
  afterFingerprint: string;
  status: "applied" | "undone" | "superseded";
}

export interface RestoreOptions {
  label: string;
  sourceLabel?: string;
  scope?: RestoreScope;
  expectedCurrentContent?: string;
}

export interface PersistedPluginData {
  schemaVersion?: number;
  settings?: Partial<GitNoteHistorySettings>;
  undoStack?: UndoSnapshot[];
  restoreReceipts?: RestoreReceipt[];
  recoveryBaskets?: Record<string, RecoveryBasketState>;
  historicalSandboxes?: Record<string, HistoricalSandboxRecord>;
  localSnapshots?: Record<string, LocalHistorySnapshot>;
  reviewAnnotations?: Record<string, ReviewAnnotation>;
  fileReviewStates?: Record<string, FileReviewState>;
  reviewInboxCheckpoints?: Record<string, ReviewInboxCheckpoint>;
}

export type VersionReference =
  | { kind: "working"; label: string }
  | { kind: "commit"; commit: GitCommitVersion };

export interface DetailRequest {
  filePath: string;
  repositoryRoot: string;
  base: VersionReference;
  target: VersionReference;
  /** A timeline row opens its diff with the clicked version on the right. */
  restoreFromTarget?: boolean;
  initialMode?: DetailMode;
  readOnly?: boolean;
  allowRecoveryCollection?: boolean;
  recoverySourceOverride?: RecoveryBasketSource;
  baseContentOverride?: string;
  targetContentOverride?: string;
}
import type { RecoveryBasketState } from "./recovery-basket/types";
