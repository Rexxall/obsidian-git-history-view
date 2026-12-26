import { App, Component, MarkdownRenderer, Modal, Setting, TFile, setIcon } from "obsidian";
import { buildLinkImpact, type LinkImpact } from "../analysis/link-impact";
import {
  buildRecoveryImpactWave,
  extractFrontmatterAliases,
  type IncomingKnowledgeReference,
  type RecoveryImpactWave
} from "../analysis/recovery-impact";
import { semanticDiffSteps, semanticGroupLabel, type SemanticChange } from "../diff/semantic-diff";
import type { RestoreScope } from "../models";
import { linePartSteps, runInSlices, type Steps } from "../diff/stepped-diff";
import { tr } from "../i18n";

export interface RestorePreviewOptions {
  file: TFile;
  title: string;
  currentContent: string;
  targetContent: string;
  label: string;
  sourceLabel?: string;
  scope: RestoreScope;
  confirmText: string;
  onConfirm: () => Promise<void>;
  onSaveCopy?: () => Promise<void>;
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

interface RestoreAnalysis {
  stats: { added: number; deleted: number };
  semantic: SemanticChange[];
  impact: LinkImpact;
  wave: RecoveryImpactWave;
}

function* lineStatSteps(before: string, after: string): Steps<RestoreAnalysis["stats"]> {
  let added = 0;
  let deleted = 0;
  for (const part of yield* linePartSteps(before, after)) {
    if (part.added) added += part.count;
    if (part.removed) deleted += part.count;
  }
  return { added, deleted };
}

export class RestorePreviewModal extends Modal {
  private readonly renderer = new Component();
  private closed = false;

  constructor(app: App, private readonly options: RestorePreviewOptions) {
    super(app);
  }

  onOpen(): void {
    this.renderer.load();
    this.modalEl.addClass("ap", "ap-modal", "gnh-modal", "git-note-history-restore-preview-modal");
    this.setTitle(this.options.title);
    const intro = this.contentEl.createDiv({ cls: "git-note-history-restore-preflight" });
    const title = intro.createDiv({ cls: "git-note-history-restore-preflight-title" });
    setIcon(title.createSpan(), "shield-check");
    const text = title.createDiv();
    text.createEl("strong", { text: this.options.label });
    text.createDiv({
      text: tr(`${this.options.file.path}${this.options.sourceLabel ? ` · 来源 ${this.options.sourceLabel}` : ""}`, `${this.options.file.path}${this.options.sourceLabel ? ` · from ${this.options.sourceLabel}` : ""}`)
    });

    const metrics = intro.createDiv({ cls: "git-note-history-restore-metrics" });
    const progress = metrics.createSpan({ text: tr("正在核对变化…", "Checking the changes…") });

    const result = this.contentEl.createEl("details", { cls: "git-note-history-restore-result" });
    result.createEl("summary", { text: tr("查看恢复后的完整内容", "View the full restored content") });
    const preview = result.createDiv({ cls: "markdown-preview-view git-note-history-restore-markdown-preview" });
    // Rendering a big note takes a while and most restores never open this, so it waits until then.
    let rendered = false;
    result.addEventListener("toggle", () => {
      if (rendered || !result.open) return;
      rendered = true;
      void MarkdownRenderer.render(
        this.app,
        this.options.targetContent,
        preview,
        this.options.file.path,
        this.renderer
      );
    });

    const safety = this.contentEl.createDiv({ cls: "git-note-history-restore-safety-note" });
    setIcon(safety.createSpan(), "history");
    safety.createSpan({
      text: tr("确认后会先保存恢复前内容并生成回执；插件不会修改 HEAD、分支或 Git 暂存区。", "On confirm, the content before the restore is saved and a receipt is kept; the plugin never changes HEAD, branches or the Git staging area.")
    });

    let cancelButton: HTMLButtonElement | null = null;
    let saveButton: HTMLButtonElement | null = null;
    let confirmButton: HTMLButtonElement | null = null;
    let actionInFlight = false;
    let checked = false;
    let allowConfirm = (): void => {};
    const beginAction = (): boolean => {
      if (actionInFlight) return false;
      actionInFlight = true;
      if (cancelButton) cancelButton.disabled = true;
      if (saveButton) saveButton.disabled = true;
      if (confirmButton) confirmButton.disabled = true;
      return true;
    };
    new Setting(this.contentEl)
      .addButton((button) => {
        cancelButton = button.buttonEl;
        button.setButtonText(tr("取消", "Cancel")).onClick(() => this.close());
      })
      .addButton((button) => {
        saveButton = button.buttonEl;
        if (!this.options.onSaveCopy) {
          button.buttonEl.hide();
          return;
        }
        button.setButtonText(tr("另存副本", "Save as copy")).onClick(async () => {
          if (!beginAction()) return;
          try {
            await this.options.onSaveCopy?.();
          } finally {
            this.close();
          }
        });
      })
      .addButton((button) => {
        confirmButton = button.buttonEl;
        allowConfirm = () => void button.setDisabled(false);
        button
          .setButtonText(this.options.confirmText)
          .setCta()
          .setDisabled(true)
          .onClick(async () => {
            if (!checked || !beginAction()) return;
            try {
              await this.options.onConfirm();
            } finally {
              this.close();
            }
          });
      });

    window.setTimeout(() => cancelButton?.focus(), 0);

    // Restoring stays off until what it changes has been worked out and shown.
    void runInSlices(this.analysisSteps(), () => !this.closed).then((analysis) => {
      if (!analysis || this.closed) return;
      this.showAnalysis(analysis.value, metrics, result);
      progress.remove();
      checked = true;
      if (!actionInFlight) allowConfirm();
    }).catch((error: unknown) => {
      if (!this.closed) progress.setText(tr(`无法核对变化：${errorText(error)}`, `Could not check the changes: ${errorText(error)}`));
    });
  }

  private *analysisSteps(): Steps<RestoreAnalysis> {
    const stats = yield* lineStatSteps(this.options.currentContent, this.options.targetContent);
    const semantic = yield* semanticDiffSteps(this.options.currentContent, this.options.targetContent);
    yield;
    const impact = buildLinkImpact(this.options.currentContent, this.options.targetContent);
    const incomingReferences = yield* this.incomingReferenceSteps(
      extractFrontmatterAliases(this.options.currentContent)
    );
    yield;
    const wave = buildRecoveryImpactWave(
      this.options.currentContent,
      this.options.targetContent,
      {
        incomingReferences,
        resolvesTarget: (relation) => Boolean(
          this.app.metadataCache.getFirstLinkpathDest(
            relation.target,
            this.options.file.path
          )
        )
      }
    );
    return { stats, semantic, impact, wave };
  }

  private showAnalysis({ stats, semantic, impact, wave }: RestoreAnalysis, metrics: HTMLElement, before: HTMLElement): void {
    const sections = createFragment();
    metrics.createSpan({ cls: "is-added", text: tr(`+${stats.added} 行`, `+${stats.added} ${stats.added === 1 ? "line" : "lines"}`) });
    metrics.createSpan({ cls: "is-removed", text: tr(`−${stats.deleted} 行`, `−${stats.deleted} ${stats.deleted === 1 ? "line" : "lines"}`) });
    metrics.createSpan({ text: tr(`${semantic.length} 个结构变化`, `${semantic.length} ${semantic.length === 1 ? "structure change" : "structure changes"}`) });
    metrics.createSpan({
      cls: wave.severity === "danger"
        ? "is-danger"
        : wave.severity === "review"
          ? "is-warning"
          : "is-safe",
      text: wave.summary
    });

    if (semantic.length > 0 || impact.removed.length > 0) {
      const checks = sections.createDiv({ cls: "git-note-history-restore-checks" });
      checks.createEl("h5", { text: tr("写回前检查", "Check before writing") });
      for (const change of semantic.slice(0, 8)) {
        checks.createDiv({
          cls: `git-note-history-restore-check is-${change.kind}`,
          text: `${change.kind === "added" ? "+" : change.kind === "removed" ? "−" : "↔"} ${semanticGroupLabel(change.group)} · ${change.label}`
        });
      }
      if (semantic.length > 8) checks.createDiv({ text: tr(`另有 ${semantic.length - 8} 项结构变化`, `${semantic.length - 8} more structure changes`) });
      for (const relation of impact.removed.slice(0, 6)) {
        checks.createDiv({
          cls: "git-note-history-restore-check is-warning",
          text: tr(`− 将移除 ${relation.kind === "tag" ? "标签" : "关系"}：${relation.label}`, `− Will remove ${relation.kind === "tag" ? "tag" : "link"}: ${relation.label}`)
        });
      }
    }

    const wavePanel = sections.createEl("details", {
      cls: `git-note-history-restore-wave is-${wave.severity}`
    });
    const waveSummary = wavePanel.createEl("summary");
    const waveIcon = waveSummary.createSpan();
    setIcon(
      waveIcon,
      wave.severity === "danger"
        ? "circle-alert"
        : wave.severity === "review"
          ? "waves"
          : "shield-check"
    );
    const waveHeading = waveSummary.createDiv();
    waveHeading.createEl("strong", { text: tr("恢复冲击波", "Restore impact") });
    waveHeading.createSpan({ text: wave.summary });
    const waveMetrics = wavePanel.createDiv({
      cls: "git-note-history-restore-wave-metrics"
    });
    waveMetrics.createDiv({
      text: `${wave.restoredRelations.length}`,
      attr: { "data-label": tr("恢复旧关系", "Old links restored") }
    });
    waveMetrics.createDiv({
      text: `${wave.missingTargets.length}`,
      attr: { "data-label": tr("恢复后断链", "Broken links after restore") }
    });
    waveMetrics.createDiv({
      text: `${wave.brokenIncomingReferences.length}`,
      attr: { "data-label": tr("受影响反链", "Affected backlinks") }
    });
    waveMetrics.createDiv({
      text: `${wave.missingAttachments.length}`,
      attr: { "data-label": tr("缺失附件", "Missing attachments") }
    });
    if (wave.findings.length === 0) {
      const safe = wavePanel.createDiv({
        cls: "git-note-history-restore-wave-safe"
      });
      setIcon(safe.createSpan(), "circle-check-big");
      safe.createSpan({
        text: tr("当前 Vault 中未发现会因这次恢复新增的断链、缺失附件或失效入站锚点。", "No new broken links, missing attachments or broken incoming anchors were found in this vault for this restore.")
      });
    } else {
      const findings = wavePanel.createDiv({
        cls: "git-note-history-restore-wave-findings"
      });
      for (const finding of wave.findings.slice(0, 16)) {
        const row = findings.createDiv({
          cls: `is-${finding.severity}`
        });
        setIcon(
          row.createSpan(),
          finding.severity === "danger"
            ? "circle-alert"
            : finding.severity === "warning"
              ? "triangle-alert"
              : "minus"
        );
        const copy = row.createDiv();
        copy.createEl("strong", { text: finding.title });
        copy.createDiv({ text: finding.detail });
      }
      if (wave.findings.length > 16) {
        findings.createDiv({
          text: tr(`另有 ${wave.findings.length - 16} 项影响未展开`, `${wave.findings.length - 16} more impacts not expanded`)
        });
      }
    }
    this.contentEl.insertBefore(sections, before);
  }

  onClose(): void {
    this.closed = true;
    this.renderer.unload();
    this.contentEl.empty();
  }

  private *incomingReferenceSteps(aliases: string[]): Steps<IncomingKnowledgeReference[]> {
    const references: IncomingKnowledgeReference[] = [];
    const aliasesByLower = new Map(
      aliases.map((alias) => [alias.toLocaleLowerCase(), alias])
    );
    for (const source of this.app.vault.getMarkdownFiles()) {
      yield;
      if (source.path === this.options.file.path) continue;
      const cache = this.app.metadataCache.getFileCache(source);
      const groups = [
        { kind: "link" as const, items: cache?.links ?? [] },
        { kind: "embed" as const, items: cache?.embeds ?? [] }
      ];
      for (const group of groups) {
        for (const item of group.items) {
          const raw = item.link.trim();
          const subpathIndex = [raw.indexOf("#"), raw.indexOf("^")]
            .filter((index) => index >= 0)
            .sort((a, b) => a - b)[0];
          const linkpath = (
            subpathIndex === undefined ? raw : raw.slice(0, subpathIndex)
          ).trim();
          const destination = this.app.metadataCache.getFirstLinkpathDest(
            linkpath,
            source.path
          );
          if (destination?.path !== this.options.file.path) continue;
          const subpath = subpathIndex === undefined
            ? undefined
            : raw.slice(subpathIndex);
          const viaAlias = aliasesByLower.get(linkpath.toLocaleLowerCase());
          references.push({
            sourcePath: source.path,
            sourceLabel: source.basename,
            kind: group.kind,
            ...(subpath ? { subpath } : {}),
            ...(viaAlias ? { viaAlias } : {})
          });
        }
      }
    }
    return references;
  }
}
