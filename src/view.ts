import { createPhonePreview } from "./phonePreview";
import { layoutForNote, type ArticleLayoutMode } from "./articleLayout";
import { App, ItemView, MarkdownView, Modal, Notice, sanitizeHTMLToDom, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type ObsidianAgentPlugin from "./main";
import { autoCopyChoice, buildCopyPlan, COPY_HTML_BUDGET_BYTES, formatBytes, type CopyPlan, type CopyTaskState } from "./copyPlan";
import { convertForWeChat } from "./imageConversion";
import { optimizeAnimatedGif } from "./gifOptimizer";
import { inspectImage, planWeChatImage } from "./images";
import { describeImageProblem, galleryProblemSummary, missingImageInspection, type ImageProblem } from "./imageProblems";
import { imageProviderLabel, resolveGeneratedProvider } from "./imageRouting";
import { ThemeLibraryModal } from "./themeLibraryModal";
import { loadPreviewIfCurrent } from "./previewLoader";
import { applyCompactTheme } from "./compactLayout";
import { assetIdempotencyKey, uploadFileName } from "./wechatSync";
import { Workbench, type WorkbenchTab } from "./workbench";
import { removeMaterialCallouts } from "./articleFlow";
import { extractMarkdownImageSources, markdownToPlainText } from "./wechat";
import { canRegenerateImage, type ImageAsset } from "./types";
import { Studio } from "./studio";
import { hasDraftRoute, themeGroups } from "./studioModel";

export const VIEW_TYPE = "obsidian-agent-view";
export const WRITEX_ICON = "sprout";

type ActiveTab = WorkbenchTab;
const WORKBENCH_TABS: ReadonlySet<ActiveTab> = new Set(["home", "stats", "cover"]);
type GalleryFilter = "all" | "generated" | "manual" | "original" | "optimized";
type ImageTask = "agent-image" | "openai-image";

const PREVIEW_DEVICE = { label: "iPhone 16", width: 375, height: 813 } as const;
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function imageStageError(stage: string, source: string, error: unknown): Error {
  return new Error(`${stage}失败：${source} · ${errorMessage(error)}`, { cause: error });
}

type CopyChoice = "inline" | "optimize" | "relay" | "text-only" | "exclude";

class CopyPlanModal extends Modal {
  private chosen = false;

  constructor(
    app: App,
    private readonly plan: CopyPlan,
    private readonly relayConfigured: boolean,
    private readonly choose: (choice: CopyChoice) => void,
    private readonly cancel: () => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.modalEl.addClass("oa-copy-plan-modal");
    this.setTitle("复制微信格式 · 预检");
    const container = this.contentEl;
    container.empty();
    container.createEl("p", {
      text: "WriteX 还没有编码图片或写入剪贴板。请先确认体积和处理路径。",
    });
    const summary = container.createDiv({ cls: "oa-copy-plan-summary" });
    for (const [label, value] of [
      ["文章", `${this.plan.articleCharacters} 字`],
      ["排版", this.plan.layoutLabel],
      ["图片", `${this.plan.imageCount} 张`],
      ["原图总量", formatBytes(this.plan.originalImageBytes)],
      ["预计 Base64", formatBytes(this.plan.estimatedBase64Bytes)],
      ["预计剪贴板 HTML", formatBytes(this.plan.estimatedClipboardHtmlBytes)],
      ["Relay", this.plan.relayRecommendation],
      ["远程上传", "尚未发生"],
      ["WriteX 积分", "0"],
    ]) {
      const row = summary.createDiv();
      row.createSpan({ text: label });
      row.createEl("strong", { text: value });
    }
    const issues = container.createDiv({ cls: "oa-copy-plan-issues" });
    for (const issue of this.plan.issues) {
      issues.createDiv({
        cls: `oa-copy-plan-issue is-${issue.level}`,
        text: `${issue.level === "block" ? "阻塞" : issue.level === "warn" ? "警告" : "已处理"} · ${issue.message}${issue.source ? `（${issue.source}）` : ""}`,
      });
    }
    const images = container.createDiv({ cls: "oa-copy-plan-images" });
    for (const image of this.plan.images) {
      const row = images.createDiv({ cls: "oa-copy-plan-image" });
      if (image.problem.status === "unrepairable") {
        const file = this.app.vault.getAbstractFileByPath(image.source);
        if (file instanceof TFile) row.createEl("img", {
          cls: "oa-copy-plan-problem-preview",
          attr: { src: this.app.vault.getResourcePath(file), alt: image.problem.articleLabel ?? "异常图片" },
        });
        else row.createDiv({ cls: "oa-copy-plan-problem-preview is-fallback", text: image.problem.articleLabel ?? "异常图片" });
      }
      row.createEl("strong", { text: image.source });
      if (image.problem.status !== "ready") {
        row.createEl("span", { cls: image.problem.status === "unrepairable" ? "oa-copy-plan-problem" : "oa-copy-plan-route", text: `${image.problem.articleLabel ? `${image.problem.articleLabel} · ` : ""}${image.problem.reason}` });
      }
      const dimensions = image.width && image.height ? `${image.width}×${image.height}` : "宽高未知";
      const animation = image.animated
        ? ` · ${image.frameCount ?? "?"} 帧 · ${image.frameRate?.toFixed(1) ?? "?"} fps · ${image.durationSeconds?.toFixed(2) ?? "?"} 秒`
        : "";
      row.createSpan({ text: `${image.mimeType} · ${formatBytes(image.byteLength)} · ${dimensions}${animation}` });
      row.createSpan({ cls: "oa-copy-plan-route", text: `路径：${image.path} · ${image.recommendation}` });
    }
    const actions = container.createDiv({ cls: "oa-copy-plan-actions" });
    this.action(actions, "直接内嵌并复制", "inline", !this.plan.canDirectCopy, this.plan.canDirectCopy);
    this.action(actions, "优化图片后复制", "optimize", !this.plan.images.some(image => image.path.startsWith("optimize")));
    this.action(actions, `排除 ${this.plan.excludableImages.length} 张异常图片并复制`, "exclude", !this.plan.excludableImages.length);
    const relayEligible = this.plan.images.every(image => image.path === "inline" || image.relayEligible);
    this.action(actions, "使用自建 Relay 准备公众号图片", "relay", !this.relayConfigured || !relayEligible);
    this.action(actions, "只复制文字和排版", "text-only", false);
    const cancel = actions.createEl("button", { text: "取消", attr: { type: "button" } });
    cancel.onclick = () => this.close();
  }

  override onClose(): void {
    if (!this.chosen) this.cancel();
  }

  private action(container: HTMLElement, label: string, choice: CopyChoice, disabled: boolean, primary = false): void {
    const button = container.createEl("button", {
      cls: primary ? "mod-cta" : "",
      text: label,
      attr: { type: "button" },
    });
    button.disabled = disabled;
    button.onclick = () => {
      this.chosen = true;
      this.close();
      this.choose(choice);
    };
  }
}

class RelayCopyConfirmModal extends Modal {
  private settled = false;

  constructor(
    app: App,
    private readonly accountName: string,
    private readonly imageSources: string[],
    private readonly settle: (confirmed: boolean) => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle("确认准备公众号图片");
    const container = this.contentEl;
    container.createEl("p", { text: `目标公众号：${this.accountName}` });
    container.createEl("p", { text: `即将准备正文图片：${this.imageSources.length} 张` });
    const list = container.createEl("ul", { cls: "oa-relay-image-list" });
    for (const source of this.imageSources) list.createEl("li", { text: source });
    container.createEl("p", { text: "只上传正文图片并取得微信 URL；不创建草稿、不更新草稿、不发布、不群发。" });
    container.createEl("p", { text: "路径：用户自建 Relay · WriteX 积分：0" });
    const actions = container.createDiv({ cls: "oa-modal-actions" });
    const cancel = actions.createEl("button", { text: "取消", attr: { type: "button" } });
    cancel.onclick = () => this.close();
    const confirm = actions.createEl("button", { cls: "mod-cta", text: "确认准备并复制", attr: { type: "button" } });
    confirm.onclick = () => {
      this.settled = true;
      this.settle(true);
      this.close();
    };
  }

  override onClose(): void {
    if (!this.settled) this.settle(false);
  }
}

class RelayIdentityConfirmModal extends Modal {
  private settled = false;

  constructor(
    app: App,
    private readonly relayUrl: string,
    private readonly settle: (confirmed: boolean) => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.setTitle("确认检查 Relay 公众号身份");
    const container = this.contentEl;
    container.createEl("p", { text: `即将连接：${this.relayUrl}` });
    container.createEl("p", { text: "这一步只读取 Relay 绑定的公众号名称和账号 ID；不上传图片、不创建或更新草稿、不发布、不群发。" });
    container.createEl("p", { text: "确认前 WriteX 不会发送任何 Relay 请求。" });
    const actions = container.createDiv({ cls: "oa-modal-actions" });
    const cancel = actions.createEl("button", { text: "取消", attr: { type: "button" } });
    cancel.onclick = () => this.close();
    const confirm = actions.createEl("button", { cls: "mod-cta", text: "确认检查 Relay", attr: { type: "button" } });
    confirm.onclick = () => {
      this.settled = true;
      this.settle(true);
      this.close();
    };
  }

  override onClose(): void {
    if (!this.settled) this.settle(false);
  }
}

export class AgentView extends ItemView {
  private activeTab: ActiveTab = "preview";
  private studio: Studio | null = null;
  private browseGroup = "";
  private readonly workbench: Workbench;
  private workbenchRefreshTimer = 0;
  private previewStale = false;
  private notePath = "";
  private imageRunning = false;
  private imageTask: ImageTask | null = null;
  private imageController: AbortController | null = null;
  private imageStartedAt = 0;
  private imageProgressTimer = 0;
  private imageProgressEl: HTMLElement | null = null;
  private noteGeneration = 0;
  private galleryFilter: GalleryFilter = "all";
  private selectedAssetId = "";
  private galleryProblems = new Map<string, ImageProblem>();
  private galleryCheckProgress = "";
  private previewMarkdown = "";
  private previewSourceMarkdown = "";
  private previewFilePath = "";
  private previewUpdatedAt = "未刷新";
  private previewTheme = "default";
  private compactPreviewPending = false;
  private previewHtml = "";
  private previewRenderError = "";
  private previewLoadGeneration = 0;
  private layoutRequest = 0;
  private unsubscribeThemeService: (() => void) | null = null;
  private previewScrollRatio = 0;
  private previewRefreshTimer = 0;
  private referencedImageSyncTimer = 0;
  private editorScroller: HTMLElement | null = null;
  private editorScrollListener: (() => void) | null = null;
  private syncingScroll = false;
  private clearImageDropHandlers: (() => void) | null = null;
  private regeneratingAssetId = "";
  private copyTaskState: CopyTaskState = "idle";
  private copyProgress = "";
  private copyController: AbortController | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: ObsidianAgentPlugin) {
    super(leaf);
    this.workbench = new Workbench(plugin, {
      notePath: () => this.notePath,
      rerender: () => this.render(),
      switchTab: tab => void this.switchTab(tab),
      themeAccent: () => this.themeAccent(),
    });
  }

  openTopics(): void { void this.switchTab("home"); }

  private copyBusy(): boolean {
    return !["idle", "done", "failed", "cancelled"].includes(this.copyTaskState);
  }

  private openDraft(): void {
    if (!this.notePath || !this.isPreviewThemeReady() || this.copyBusy()) return;
    this.plugin.openWeChatSync(this.notePath, this.previewTheme, this.workbench.sendTitle(this.notePath), false);
  }

  private manageThemes(): void {
    const path = this.notePath;
    new ThemeLibraryModal(this.plugin, this.previewTheme, id => {
      if (this.notePath !== path) throw new Error("笔记已切换，请重新选择。");
      return this.selectPreviewTheme(id);
    }).open();
  }

  async openStudio(): Promise<void> {
    if (this.studio) return;
    if (!this.notePath) { new Notice("请打开一篇 Markdown 笔记。"); return; }
    if (this.copyBusy() || this.compactPreviewPending) { new Notice("请完成复制或确认精简排版。"); return; }
    this.activeTab = "preview";
    if (!await this.loadPreview()) return;
    this.render();
    this.studio = new Studio(this.plugin, this.notePath, {
      markdown: () => this.previewSourceMarkdown,
      stale: () => this.previewStale,
      busy: () => this.copyBusy(),
      progress: () => this.copyProgress,
      copy: () => void this.copyCurrentNote(),
      cancel: () => this.cancelCopyTask(),
      sync: () => this.openDraft(),
      refresh: () => this.previewStale ? void this.refreshPreview() : this.render(),
      manage: () => this.manageThemes(),
      image: source => this.resolveImage(source),
      layout: (id,mode,palette) => this.selectPreviewTheme(id,mode,palette),
      tools: tab => void this.switchTab(tab),
      close: () => { this.studio = null; },
    });
    this.studio.open();
  }

  private themeAccent(): string {
    try {
      const tokens = this.plugin.themeService.getTheme(this.plugin.getNoteState(this.notePath).themeId ?? "default", this.plugin.getNoteState(this.notePath).layoutPalette).tokens;
      return tokens.accent ?? tokens.anchor ?? "#22A05A";
    } catch { return "#22A05A"; }
  }

  override getViewType(): string {
    return VIEW_TYPE;
  }

  override getDisplayText(): string {
    return "WriteX";
  }

  override getIcon(): string {
    return WRITEX_ICON;
  }

  override async onOpen(): Promise<void> {
    this.contentEl.addClass("oa-view");
    this.registerEvent(this.app.workspace.on("file-open", file => {
      if (!(file instanceof TFile) || file.extension !== "md") return;
      if (file.path === this.notePath) return;
      this.switchNote(file.path);
      if (this.activeTab === "preview") void this.loadPreview().then(() => this.render());
      else this.render();
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (!(file instanceof TFile) || file.extension !== "md") return;
      if (this.notePath !== oldPath) return;
      this.studio?.close();
      if (this.copyBusy()) this.cancelCopyTask();
      this.notePath = file.path;
      this.noteGeneration++;
      this.previewFilePath = file.path;
      this.render();
    }));
    this.registerEvent(this.app.vault.on("delete", file => {
      if (file.path !== this.notePath) return;
      this.switchNote("");
      this.render();
    }));
    this.registerEvent(this.app.workspace.on("editor-change", (editor, info) => {
      if (info.file?.path !== this.notePath) return;
      const markdown = removeMaterialCallouts(editor.getValue());
      this.scheduleReferencedImageSync(info.file.path, markdown);
      this.previewStale = editor.getValue() !== this.previewSourceMarkdown;
      if (this.activeTab === "preview") {
        window.clearTimeout(this.previewRefreshTimer);
        this.previewRefreshTimer = window.setTimeout(() => {
          if (this.previewStale && !this.copyBusy() && this.activeTab === "preview") void this.refreshPreview();
        }, 450);
      }
      if (WORKBENCH_TABS.has(this.activeTab) && this.activeTab !== "home" && !this.workbench.isBusy()) {
        window.clearTimeout(this.workbenchRefreshTimer);
        this.workbenchRefreshTimer = window.setTimeout(() => this.render(), 900);
      }
    }));
    this.unsubscribeThemeService = this.plugin.themeService.subscribe(() => this.render());
    this.syncActiveNote();
    this.render();
  }

  override async onClose(): Promise<void> {
    this.layoutRequest++;
    this.previewLoadGeneration++;
    this.studio?.close();
    this.imageController?.abort();
    this.copyController?.abort();
    window.clearInterval(this.imageProgressTimer);
    window.clearTimeout(this.previewRefreshTimer);
    window.clearTimeout(this.workbenchRefreshTimer);
    this.workbench.dispose();
    window.clearTimeout(this.referencedImageSyncTimer);
    this.unsubscribeThemeService?.();
    this.unsubscribeThemeService = null;
    this.detachPreviewScrollSync();
    this.clearImageDropHandlers?.();
  }

  syncActiveNote(): void {
    const file = this.app.workspace.getActiveFile();
    if (!(file instanceof TFile) || file.extension !== "md") return;
    if (file.path !== this.notePath) {
      this.switchNote(file.path);
      if (this.activeTab === "preview") void this.loadPreview().then(() => this.render());
      return;
    }
    this.render();
  }

  private switchNote(notePath: string): void {
    if (notePath === this.notePath) return;
    this.studio?.close();
    if (this.copyBusy()) this.cancelCopyTask();
    window.clearTimeout(this.previewRefreshTimer);
    this.noteGeneration++;
    this.notePath = notePath;
    this.browseGroup = "";
    this.selectedAssetId = "";
    this.galleryProblems.clear();
    this.compactPreviewPending = false;
    this.resetPreviewState();
    this.previewTheme = notePath ? this.plugin.getNoteState(notePath).themeId ?? "default" : "default";
  }

  async openCopyPlanForNote(notePath: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile) || file.extension !== "md") throw new Error("要复制的文章已移动或删除。");
    const openLeaf = this.app.workspace.getLeavesOfType("markdown").find(leaf => (
      leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path
    ));
    if (openLeaf) this.app.workspace.revealLeaf(openLeaf);
    else await this.app.workspace.getLeaf("tab").openFile(file);
    this.switchNote(file.path);
    this.activeTab = "preview";
    await this.copyCurrentNote();
  }

  async previewCompactLayout(notePath: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile) || file.extension !== "md") throw new Error("要预览的文章已移动或删除。");
    this.switchNote(file.path);
    this.previewTheme = "compact";
    this.compactPreviewPending = true;
    this.activeTab = "preview";
    await this.loadPreview();
    this.render();
  }

  private async applyCompactLayout(): Promise<void> {
    if (!this.notePath || !this.compactPreviewPending) return;
    const state = this.plugin.getNoteState(this.notePath);
    try {
      await applyCompactTheme({ state, persist: () => this.plugin.persist() });
    } catch (error) { this.render(); throw error; }
    this.compactPreviewPending = false;
    this.previewTheme = "compact";
    this.render();
    new Notice("已采用精简排版；同步前仍可继续预览或切回其他排版。");
  }

  private cancelCompactPreview(): void {
    if (!this.notePath) return;
    this.compactPreviewPending = false;
    this.previewTheme = this.plugin.getNoteState(this.notePath).themeId ?? "default";
    this.render();
  }

  private render(): void {
    const container = this.contentEl;
    this.detachPreviewScrollSync();
    this.studio?.refresh();
    container.empty();
    this.renderHeader(container);
    const body = container.createDiv({ cls: "oa-body" });
    if (WORKBENCH_TABS.has(this.activeTab)) {
      body.addClass("wx-body");
      this.workbench.render(this.activeTab, body);
      return;
    }
    if (!this.notePath) {
      this.renderNoNote(body);
      return;
    }
    if (this.activeTab === "gallery") this.renderGallery(body);
    if (this.activeTab === "preview") this.renderPreview(body);
  }

  private renderHeader(container: HTMLElement): void {
    const header = container.createDiv({ cls: "oa-header wx-header" });
    const bar = header.createDiv({ cls: "wx-topbar" });
    const brand = bar.createSpan({ cls: "wx-header-note" });
    brand.setText(this.notePath ? (this.notePath.split("/").pop()?.replace(/\.md$/i, "") ?? "WriteX") : "WriteX");
    const studio = bar.createEl("button", { cls: "wx-open-studio", attr: { type: "button" } });
    setIcon(studio.createSpan(), "expand");
    studio.createSpan({ text: "排版工作室" });
    studio.disabled = !this.notePath || this.copyBusy() || this.compactPreviewPending;
    studio.onclick = () => void this.openStudio();
    const settings = bar.createEl("button", { cls: "wx-icon-btn", attr: { type: "button", "aria-label": "WriteX 设置", title: "WriteX 设置" } });
    setIcon(settings, "settings");
    settings.onclick = () => this.plugin.openSettings();
    this.renderTabs(header);
  }

  private renderTabs(container: HTMLElement): void {
    const tabs = container.createDiv({ cls: "oa-tabs", attr: { role: "tablist" } });
    const definitions: Array<{ id: ActiveTab; label: string }> = [
      { id: "home", label: "选题" },
      { id: "preview", label: "排版" },
      { id: "gallery", label: "图片" },
      { id: "cover", label: "封面" },
      { id: "stats", label: "统计" },
    ];
    for (const definition of definitions) {
      const button = tabs.createEl("button", {
        attr: { type: "button", role: "tab", "aria-selected": String(this.activeTab === definition.id) },
      });
      const active = this.activeTab === definition.id;
      button.toggleClass("is-active", active);
      button.setAttribute("aria-selected", String(active));
      button.createSpan({ text: definition.label });
      const badge = this.workbench.tabBadge(definition.id);
      if (badge?.tone === "dot") button.createSpan({ cls: "wx-tab-dot" });
      else if (badge) button.createSpan({ cls: `wx-tab-badge is-${badge.tone}`, text: badge.text });
      if (definition.id === "preview" && this.previewStale) button.createSpan({ cls: "wx-tab-dot", attr: { title: "正文有改动，预览未刷新" } });
      button.onclick = () => void this.switchTab(definition.id);
    }
  }

  private renderNoNote(container: HTMLElement): void {
    const empty = container.createDiv({ cls: "oa-empty" });
    const icon = empty.createSpan();
    setIcon(icon, "file-text");
    empty.createEl("strong", { text: "先打开一篇 Markdown 笔记" });
    empty.createEl("p", { text: "打开笔记即可实时预览公众号排版、复制富文本或一键传到公众号草稿箱。" });
  }

  private renderGallery(container: HTMLElement): void {
    const state = this.plugin.getNoteState(this.notePath);
    const toolbar = container.createDiv({ cls: "oa-gallery-toolbar" });
    const filters: Array<{ id: GalleryFilter; label: string }> = [
      { id: "all", label: "全部" },
      { id: "generated", label: "AI 生成" },
      { id: "manual", label: "手动导入" },
      { id: "original", label: "原图" },
      { id: "optimized", label: "公众号优化" },
    ];
    const picker = toolbar.createDiv({ cls: "oa-filter-picker" });
    for (const filter of filters) {
      const count = filter.id === "all" ? state.assets.length : state.assets.filter(asset => asset.source === filter.id).length;
      const button = picker.createEl("button", { attr: { type: "button" } });
      button.toggleClass("is-active", this.galleryFilter === filter.id);
      button.createSpan({ text: filter.label });
      button.createEl("small", { text: String(count) });
      button.onclick = () => {
        this.galleryFilter = filter.id;
        this.selectedAssetId = "";
        this.render();
      };
    }
    const input = toolbar.createEl("input", { attr: { type: "file", accept: "image/*", multiple: "" } });
    input.addClass("oa-visually-hidden");
    input.onchange = () => void this.importFiles(input.files);
    const importButton = toolbar.createEl("button", { cls: "oa-import", attr: { type: "button" } });
    const importIcon = importButton.createSpan();
    setIcon(importIcon, "upload");
    importButton.createSpan({ text: "导入" });
    importButton.onclick = () => input.click();
    const check = toolbar.createEl("button", { text: this.galleryCheckProgress || "检查图片", attr: { type: "button" } });
    check.disabled = Boolean(this.galleryCheckProgress);
    check.onclick = () => void this.checkGalleryImages(state.assets);
    if (this.imageRunning && this.imageController) {
      const stop = toolbar.createEl("button", { text: "停止生图", attr: { type: "button" } });
      stop.onclick = () => this.stopImageRun();
    }
    if (this.galleryProblems.size) toolbar.createEl("small", { text: galleryProblemSummary([...this.galleryProblems.values()]) });

    const assets = state.assets.filter(asset => this.galleryFilter === "all" || asset.source === this.galleryFilter);
    if (!assets.length) {
      const empty = container.createDiv({ cls: "oa-gallery-empty" });
      const emptyIcon = empty.createSpan();
      setIcon(emptyIcon, "images");
      empty.createEl("strong", { text: this.galleryFilter === "generated" ? "还没有 AI 图片" : "图片集还是空的" });
      empty.createEl("p", { text: "从本地导入图片，或在正文中插入图片。" });
      const button = empty.createEl("button", { text: "导入图片", attr: { type: "button" } });
      button.onclick = () => input.click();
      return;
    }
    if (!assets.some(asset => asset.id === this.selectedAssetId)) this.selectedAssetId = assets[0].id;
    const grid = container.createDiv({ cls: "oa-gallery-grid" });
    for (const asset of assets) {
      const card = grid.createEl("button", { cls: "oa-asset-card", attr: { type: "button" } });
      card.setAttribute("title", "点击管理；拖到正文可插入图片");
      card.onpointerdown = event => this.armImageDrag(event, card, asset);
      card.toggleClass("is-selected", asset.id === this.selectedAssetId);
      const problem = this.galleryProblems.get(asset.id);
      card.toggleClass("is-image-problem", problem?.status === "unrepairable");
      if (problem?.status === "unrepairable") card.setAttribute("title", `图片异常：${problem.reason}`);
      card.toggleClass("is-generating", asset.id === this.regeneratingAssetId);
      const viewport = card.createDiv({ cls: "oa-asset-viewport" });
      const image = viewport.createEl("img", { attr: { src: this.resourcePath(asset), alt: asset.prompt ?? asset.name } });
      image.draggable = false;
      if (asset.id === this.regeneratingAssetId) {
        const loading = viewport.createDiv({ cls: "oa-asset-loading" });
        const loadingIcon = loading.createSpan();
        setIcon(loadingIcon, "refresh-cw");
        loading.createSpan({ text: "重新生成中" });
        this.imageProgressEl = loading.createSpan({ cls: "oa-image-progress-time" });
        this.updateImageProgress();
      }
      const meta = card.createDiv({ cls: "oa-asset-meta" });
      meta.createSpan({ cls: "oa-asset-source", text: imageProviderLabel(asset) });
      meta.createEl("small", { text: asset.name });
      card.onclick = event => {
        if (card.hasClass("is-dragging")) {
          event.preventDefault();
          return;
        }
        this.selectedAssetId = asset.id;
        this.render();
      };
    }
    const selected = assets.find(asset => asset.id === this.selectedAssetId);
    if (selected) this.renderGalleryActions(container, selected);
  }

  private async checkGalleryImages(assets: ImageAsset[]): Promise<void> {
    this.galleryProblems.clear();
    for (let index = 0; index < assets.length; index += 1) {
      const asset = assets[index];
      this.galleryCheckProgress = `检查 ${index + 1}/${assets.length}`;
      this.render();
      const file = this.app.vault.getAbstractFileByPath(asset.filePath);
      let inspection;
      try {
        inspection = file instanceof TFile
          ? inspectImage(await this.app.vault.readBinary(file), { fileName: file.name })
          : missingImageInspection("图片文件已移动或删除。");
      } catch (error) {
        inspection = missingImageInspection(errorMessage(error));
      }
      this.galleryProblems.set(asset.id, describeImageProblem({ source: asset.filePath, inspection }));
    }
    this.galleryCheckProgress = "";
    this.render();
  }

  private renderGalleryActions(container: HTMLElement, asset: ImageAsset): void {
    const actions = container.createDiv({ cls: "oa-gallery-actions" });
    const details = actions.createDiv();
    details.createEl("strong", { text: asset.name });
    details.createEl("span", {
      text: asset.source === "generated"
        ? `${imageProviderLabel(asset)} · ${asset.model ?? "历史模型未记录"} · WriteX 积分 ${asset.writeCredits ?? 0}`
        : asset.source === "optimized"
          ? `${asset.optimizationSummary ?? "保留动画优化"} · 原图：${asset.relatedOriginalPath ?? "未记录"}`
          : asset.source === "original"
            ? `原始文件 · 公众号优化版：${asset.relatedOptimizedPath ?? "尚未生成"}`
            : "手动导入 · 已保存到 Vault",
    });
    if (canRegenerateImage(asset)) {
      const regenerate = actions.createEl("button", {
        cls: "oa-regenerate",
        attr: { type: "button", title: "使用原提示词生成新图" },
      });
      const regenerateIcon = regenerate.createSpan();
      setIcon(regenerateIcon, "refresh-cw");
      regenerate.createSpan({ text: this.regeneratingAssetId ? "生成中" : "重新生成" });
      regenerate.disabled = Boolean(this.regeneratingAssetId);
      regenerate.onclick = () => void this.regenerateImage(asset);
    }
    if (asset.source === "optimized" && asset.relatedOriginalPath) {
      const original = actions.createEl("button", { text: "使用原图", attr: { type: "button" } });
      original.disabled = Boolean(this.regeneratingAssetId);
      original.onclick = async () => {
        try {
          await this.plugin.insertImagePath(this.notePath, asset.relatedOriginalPath!);
          new Notice("已在当前光标位置插入关联原图；公众号优化版仍保留在图片集。");
        } catch (error) {
          new Notice(errorMessage(error));
        }
      };
    }
    if (asset.source === "original" && asset.relatedOptimizedPath) {
      const optimized = actions.createEl("button", { text: "使用公众号优化版", attr: { type: "button" } });
      optimized.disabled = Boolean(this.regeneratingAssetId);
      optimized.onclick = async () => {
        try {
          await this.plugin.insertImagePath(this.notePath, asset.relatedOptimizedPath!);
          new Notice("已在当前光标位置插入关联的公众号优化版；原图仍保留在图片集。");
        } catch (error) {
          new Notice(errorMessage(error));
        }
      };
    }
    const copy = actions.createEl("button", { text: "复制图片", attr: { type: "button" } });
    copy.disabled = Boolean(this.regeneratingAssetId);
    copy.onclick = async () => {
      try {
        await this.plugin.copyImage(asset);
        new Notice("图片已复制。");
      } catch (error) {
        new Notice(errorMessage(error));
      }
    };
    const insert = actions.createEl("button", { cls: "mod-cta", text: "插入正文", attr: { type: "button" } });
    insert.disabled = Boolean(this.regeneratingAssetId);
    insert.onclick = async () => {
      try {
        await this.plugin.insertImage(this.notePath, asset);
        new Notice("图片已插入当前光标位置。");
      } catch (error) {
        new Notice(errorMessage(error));
      }
    };
  }

  private renderPreview(container: HTMLElement): void {
    const state = this.plugin.getNoteState(this.notePath);
    const currentThemeId = this.compactPreviewPending ? "compact" : state.themeId ?? "default";
    this.previewTheme = currentThemeId;
    const themes = this.plugin.themeService.listThemes();
    const toolbar = container.createDiv({ cls: "oa-preview-toolbar" });
    const layout = toolbar.createDiv({cls:"wx-layout-pickers"});
    const groups = themeGroups(themes);
    const group = groups.find(g=>g.label===this.browseGroup) ?? groups.find(g=>g.items.some(t=>t.id===currentThemeId)) ?? groups[0];
    const type = layout.createEl("select", { attr: { "aria-label": "文章类型" } });
    for (const g of groups) type.createEl("option", { value:g.label, text:g.label });
    type.value = group.label;
    type.disabled = this.copyBusy();
    type.onchange = () => { this.browseGroup=type.value; this.render(); };
    const theme = layout.createEl("select", { attr: { "aria-label": "视觉模板" } });
    theme.createEl("option", { value:"", text:"选择模板" }).disabled=true;
    for (const option of group.items) {
      const status = this.themeStatusLabel(option.status,option.task?.message);
      theme.createEl("option",{value:option.id,text:option.name + (status==="已安装"?"":" · "+status)});
    }
    theme.value = group.items.some(t=>t.id===currentThemeId) ? currentThemeId : "";
    theme.onchange = () => void this.selectPreviewTheme(theme.value);
    theme.disabled=this.copyBusy();
    const currentTheme = themes.find(option => option.id === currentThemeId);
    const currentStatus = currentTheme
      ? this.themeStatusLabel(currentTheme.status, currentTheme.task?.message)
      : "失败";
    const palettes = currentTheme && ["builtin", "installed", "update"].includes(currentTheme.status) ? this.plugin.themeService.listPalettes(currentThemeId) : [];
    if (palettes.length) {
      const dots = toolbar.createDiv({ cls: "wx-palettes", attr: { "aria-label": "色板" } });
      const selected = state.layoutPalette ?? this.plugin.themeService.getPaletteId(currentThemeId) ?? "";
      const base = (() => { try { return this.plugin.themeService.getTheme(currentThemeId, "").tokens; } catch { return {}; } })();
      for (const palette of [{ id: "", name: "默认", tokens: {} as Record<string, string> }, ...palettes]) {
        const color = palette.tokens.accent ?? palette.tokens.anchor ?? palette.tokens.deep ?? (palette.id ? Object.values(palette.tokens)[0] : base.accent ?? base.anchor) ?? "#888";
        const dot = dots.createEl("button", { cls: `wx-palette${palette.id === selected ? " is-on" : ""}`, attr: { type: "button", title: `色板：${palette.name}`, "aria-label": `色板：${palette.name}` } });
        dot.style.setProperty("--wx-swatch", color);
        dot.setAttribute("aria-pressed", String(palette.id === selected));
        dot.disabled = this.copyBusy();
        dot.onclick = () => void this.selectPreviewTheme(currentThemeId, state.articleLayout ?? "source", palette.id);
      }
    }
    if (!this.isPreviewThemeReady() || this.previewStale || !theme.value) {
      const status = !this.isPreviewThemeReady() ? currentStatus :
        this.previewStale ? "正文有改动" : "当前：" + (currentTheme?.name ?? currentThemeId);
      toolbar.createEl("span", {
        cls: this.previewStale || !this.isPreviewThemeReady() ? "is-stale" : "",
        text: status, attr: { "aria-live": "polite", title: status },
      });
    }
    if (this.compactPreviewPending) {
      const apply = toolbar.createEl("button", { cls: "mod-cta", text: "采用精简排版", attr: { type: "button" } });
      apply.onclick = () => void this.applyCompactLayout().catch(error => new Notice(errorMessage(error)));
      const cancel = toolbar.createEl("button", { text: "保留原排版", attr: { type: "button" } });
      cancel.onclick = () => this.cancelCompactPreview();
    }

    if (currentTheme && ["waiting", "failed"].includes(currentTheme.status)) {
      const retry = toolbar.createEl("button", { text: "重试", attr: { type: "button" } });
      retry.onclick = () => void this.selectPreviewTheme(currentThemeId);
    }
    const tools = toolbar.createDiv({ cls: "wx-layout-tools" });
    if (!this.compactPreviewPending) {
      const auto = state.articleLayout === "auto";
      const format = tools.createEl("button", {
        cls: "oa-article-layout",
        text: "按模板排版",
        attr: { type: "button", "aria-pressed": String(auto), title: auto ? "切换到原稿格式" : "识别分段、步骤与重点" },
      });
      setIcon(format.createSpan({cls: "wx-toggle-icon"}), auto ? "check" : "align-left");
      format.disabled = this.copyBusy();
      format.onclick = () => void this.selectPreviewTheme(currentThemeId, auto ? "source" : "auto");
    }
    const manage = tools.createEl("button", { attr: { type: "button", "aria-label": "管理排版", title: "管理排版" } });
    setIcon(manage, "sliders-horizontal");
    manage.disabled = this.copyBusy();
    manage.onclick = () => this.manageThemes();
    const refresh = tools.createEl("button", { cls: "oa-refresh", attr: { type: "button", "aria-label": "刷新预览", title: "刷新预览" } });
    setIcon(refresh, "refresh-cw");
    refresh.disabled = this.copyBusy();
    refresh.onclick = () => void this.refreshPreview();

    const stage = container.createDiv({ cls: "oa-preview-stage" });
    const article = createPhonePreview(stage, "oa-wechat-article", "手机预览 · " + PREVIEW_DEVICE.label);
    if (this.previewMarkdown) {
      try {
        const rendered = this.plugin.themeService.render(
          this.previewSourceMarkdown,
          currentThemeId,
          source => this.resolveImage(source),
          layoutForNote(state, this.notePath),
        );
        this.previewHtml = rendered.html;
        this.previewRenderError = "";
      } catch (error) {
        this.previewRenderError = errorMessage(error);
      }
      if (this.previewHtml) article.appendChild(sanitizeHTMLToDom(this.previewHtml));
      if (this.previewRenderError) {
        article.createDiv({ cls: "oa-skill-stale-banner", text: `排版不可用：${this.previewRenderError}。已保留上一次有效预览。` });
      }
    } else {
      article.createEl("p", { text: "点击刷新，读取当前 Markdown 笔记。" });
    }
    this.attachPreviewScrollSync(article);
    const footer = container.createDiv({ cls: "oa-preview-footer" });
    const connected=hasDraftRoute(this.plugin.agentSettings);
    const row=footer.createDiv({cls:"wx-deliver"});
    const copy = row.createEl("button", {
      cls: connected ? "" : "mod-cta",
      text: "复制微信格式",
      attr: { type: "button" },
    });
    const copyBusy = !["idle", "done", "failed", "cancelled"].includes(this.copyTaskState);
    copy.disabled = !this.previewMarkdown || !this.isPreviewThemeReady() || copyBusy;
    copy.onclick = () => void this.copyCurrentNote();
    const sync = row.createEl("button",{ cls: connected ? "mod-cta" : "",text:connected ? "存入草稿箱":"连接公众号",attr:{type:"button"} });
    sync.disabled = copyBusy || (connected && (!this.isPreviewThemeReady() || !this.previewMarkdown || this.previewStale));
    sync.onclick = () => connected ? this.openDraft() : this.plugin.openSettings();
    if (state.articleLayout === "auto" && !this.compactPreviewPending && this.previewMarkdown && !this.previewRenderError) {
      const path = this.notePath, snapshot = this.previewSourceMarkdown;
      const plan = this.plugin.themeService.bodyFormatting(snapshot);
      const write = footer.createEl("button", {
        cls: "oa-write-body-format",
        text: "写入正文格式",
        attr: { type: "button", title: this.previewStale ? "正文有改动，请先刷新预览" : "将分段、加粗、步骤和行内代码写入笔记；可在编辑器撤销" },
      });
      write.hidden = !plan.edits.length;
      write.disabled = !plan.edits.length || this.previewStale || copyBusy || !this.isPreviewThemeReady();
      write.onclick = async () => {
        if (path !== this.notePath || snapshot !== this.previewSourceMarkdown || this.previewStale ||
            this.plugin.getNoteState(path).articleLayout !== "auto") return;
        try {
          this.plugin.applyNoteEdits(path, plan.edits, snapshot);
          await this.refreshPreview();
          new Notice("正文格式已写入。可在正文编辑器撤销。");
        } catch (error) { new Notice(errorMessage(error)); }
      };
    }
    if (copyBusy) {
      footer.createEl("span", { cls: "oa-copy-progress", text: this.copyProgress || "正在准备复制…" });
      const cancel = footer.createEl("button", { text: "取消", attr: { type: "button" } });
      cancel.onclick = () => this.cancelCopyTask();
    } else if (this.copyTaskState === "done" && this.copyProgress) {
      footer.createEl("span", { cls: "oa-copy-progress is-done", text: this.copyProgress });
    }
  }

  private themeStatusLabel(status: string, message?: string): string {
    if (status === "builtin" || status === "installed") return "已安装";
    if (status === "available") return "安装";
    if (status === "update") return "有更新";
    if (status === "installing") return message || "正在安装";
    if (status === "waiting") return "等待网络";
    return "失败";
  }

  private async selectPreviewTheme(selectedId: string, mode: ArticleLayoutMode = "auto", palette?: string): Promise<void> {
    if (!selectedId || !this.notePath || this.copyBusy()) return;
    const notePath = this.notePath, note = this.noteGeneration, request = ++this.layoutRequest;
    const current = () => request === this.layoutRequest && note === this.noteGeneration && notePath === this.notePath;
    try {
      try { this.plugin.themeService.getTheme(selectedId); }
      catch { await this.plugin.themeService.install(selectedId); }
      if (!current() || !await this.loadPreview() || !current()) return;
      const state = this.plugin.getNoteState(notePath);
      const previous = { themeId: state.themeId, articleLayout: state.articleLayout, layoutPalette: state.layoutPalette };
      const selectedPalette = palette ?? (selectedId === state.themeId ? state.layoutPalette : undefined);
      if (selectedPalette && !this.plugin.themeService.listPalettes(selectedId).some(p=>p.id===selectedPalette)) {
        throw new Error("此色板已移除，请从管理排版中恢复。");
      }
      // A malformed imported theme must not replace the note's working choice.
      this.plugin.themeService.render(this.previewSourceMarkdown, selectedId, source => this.resolveImage(source),
        layoutForNote({ ...state, articleLayout: mode, layoutPalette: selectedPalette }, notePath));
      state.themeId = selectedId;
      state.articleLayout = mode;
      state.layoutPalette = selectedPalette;
      try {
        if (previous.themeId !== selectedId || previous.articleLayout !== mode || previous.layoutPalette !== selectedPalette) await this.plugin.persist();
      } catch (error) {
        if (state.themeId === selectedId && state.articleLayout === mode && state.layoutPalette === selectedPalette) Object.assign(state, previous);
        throw error;
      }
      if (!current()) return;
      this.compactPreviewPending = false;
      this.previewTheme = selectedId;
      this.browseGroup = "";
      this.previewRenderError = "";
    } catch (error) {
      if (!current()) return;
      new Notice(`无法应用排版：${errorMessage(error)}`);
    }
    this.render();
  }

  private async switchTab(tab: ActiveTab): Promise<void> {
    this.activeTab = tab;
    if (tab === "gallery") {
      try {
        await this.syncReferencedImages();
      } catch (error) {
        new Notice(`同步正文图片失败：${errorMessage(error)}`);
      }
    }
    if (tab === "preview") await this.loadPreview();
    this.render();
  }

  private scheduleReferencedImageSync(notePath: string, markdown: string): void {
    window.clearTimeout(this.referencedImageSyncTimer);
    this.referencedImageSyncTimer = window.setTimeout(() => {
      void this.plugin.syncReferencedImages(notePath, markdown).then(added => {
        if (added && this.activeTab === "gallery" && this.notePath === notePath) this.render();
      }).catch(() => undefined);
    }, 350);
  }

  private async syncReferencedImages(): Promise<number> {
    if (!this.notePath) return 0;
    const file = this.app.vault.getAbstractFileByPath(this.notePath);
    if (!(file instanceof TFile)) return 0;
    const markdown = this.plugin.findMarkdownView(this.notePath)?.editor.getValue()
      ?? await this.app.vault.cachedRead(file);
    return this.plugin.syncReferencedImages(this.notePath, markdown);
  }

  private stopImageRun(): void {
    this.imageController?.abort();
  }

  private startImageRun(task: ImageTask, controller: AbortController | null): void {
    this.imageRunning = true;
    this.imageTask = task;
    this.imageController = controller;
    this.imageStartedAt = Date.now();
    window.clearInterval(this.imageProgressTimer);
    this.imageProgressTimer = window.setInterval(() => this.updateImageProgress(), 1000);
  }

  private finishImageRun(): void {
    this.imageRunning = false;
    this.imageTask = null;
    this.imageController = null;
    this.imageStartedAt = 0;
    this.imageProgressEl = null;
    window.clearInterval(this.imageProgressTimer);
    this.imageProgressTimer = 0;
  }

  private updateImageProgress(): void {
    if (!this.imageProgressEl || !this.imageStartedAt) return;
    const seconds = Math.max(0, Math.floor((Date.now() - this.imageStartedAt) / 1000));
    const minutes = Math.floor(seconds / 60);
    const remainder = String(seconds % 60).padStart(2, "0");
    this.imageProgressEl.setText(`已等待 ${minutes}:${remainder}`);
  }

  private async importFiles(files: FileList | null): Promise<void> {
    if (!files?.length || !this.notePath) return;
    let imported = 0;
    for (const file of Array.from(files)) {
      try {
        const asset = await this.plugin.importImage(this.notePath, file);
        this.selectedAssetId = asset.id;
        imported += 1;
      } catch (error) {
        new Notice(`${file.name}：${errorMessage(error)}`);
      }
    }
    if (imported) new Notice(`已导入 ${imported} 张图片。`);
    this.galleryFilter = "manual";
    this.render();
  }

  private async regenerateImage(asset: ImageAsset): Promise<void> {
    if (!this.notePath || !canRegenerateImage(asset) || this.regeneratingAssetId || this.imageRunning) return;
    const provider = resolveGeneratedProvider(asset);
    if (provider === "write-cloud") {
      new Notice("WriteX Cloud 生图尚未推出，没有发送请求或扣除积分。");
      return;
    }
    if (provider === "openai-api" && !this.plugin.agentSettings.hasImageApiKey) {
      this.plugin.openSettings();
      new Notice("这张图来自自带 API。请先恢复你的 OpenAI 图片 API Key。");
      return;
    }
    this.regeneratingAssetId = asset.id;
    const notePath = this.notePath;
    const controller = provider === "agent" ? new AbortController() : null;
    this.startImageRun(provider === "agent" ? "agent-image" : "openai-image", controller);
    this.render();
    try {
      const generated = provider === "agent"
        ? await this.plugin.generateImageWithAgent(notePath, asset.prompt, asset.messageId, controller?.signal)
        : await this.plugin.generateImageWithOpenAI(notePath, asset.prompt, asset.messageId);
      await this.plugin.persist();
      this.galleryFilter = "generated";
      this.selectedAssetId = generated.id;
      new Notice("已用原提示词生成新图，旧图已保留。");
    } catch (error) {
      new Notice(controller?.signal.aborted ? "已停止生图。" : errorMessage(error));
    } finally {
      this.regeneratingAssetId = "";
      this.finishImageRun();
      this.render();
    }
  }

  private async refreshPreview(): Promise<void> {
    const loaded = await this.loadPreview();
    if (!loaded) return;
    this.render();
  }

  private async loadPreview(): Promise<boolean> {
    const notePath = this.notePath;
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) return false;
    const generation = ++this.previewLoadGeneration;
    return loadPreviewIfCurrent({
      notePath,
      generation,
      isCurrent: (path, token) => this.notePath === path && this.previewLoadGeneration === token,
      read: () => this.plugin.readNoteMarkdown(notePath),
      commit: markdown => {
        this.previewSourceMarkdown = markdown;
        this.previewMarkdown = removeMaterialCallouts(markdown);
        this.previewStale = false;
        this.previewFilePath = file.path;
        this.previewUpdatedAt = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
      },
    }).catch(error => { new Notice("读取文章失败：" + errorMessage(error)); return false; });
  }

  private async copyCurrentNote(): Promise<void> {
    if (!await this.loadPreview()) return;
    await this.copyPreview();
    if (this.notePath === this.previewFilePath) this.render();
  }

  private resolveImage(source: string): string {
    if (/^(https?:|data:image\/|app:|blob:)/i.test(source)) return source;
    const file = this.app.metadataCache.getFirstLinkpathDest(source, this.previewFilePath || this.notePath);
    return file ? this.app.vault.getResourcePath(file) : "";
  }

  private async copyPreview(): Promise<void> {
    if (!this.previewMarkdown || !["idle", "done", "failed", "cancelled"].includes(this.copyTaskState)) return;
    const controller = new AbortController();
    this.copyController = controller;
    this.copyTaskState = "checking";
    this.copyProgress = "正在检查图片 0/0";
    this.render();
    try {
      const plan = await this.createCopyPlan(controller.signal);
      if (controller.signal.aborted) {
        this.finishCopyTask("cancelled", "已取消复制");
        return;
      }
      const auto = autoCopyChoice(plan);
      if (auto) {
        await this.executeCopyChoice(auto, plan);
        return;
      }
      this.copyProgress = "复制预检完成，等待选择处理路径";
      this.render();
      new CopyPlanModal(
        this.app,
        plan,
        Boolean(this.plugin.agentSettings.relayUrl && this.plugin.agentSettings.hasRelayKey),
        choice => void this.executeCopyChoice(choice, plan),
        () => this.finishCopyTask("cancelled", "已取消复制，未写入剪贴板"),
      ).open();
    } catch (error) {
      if (controller.signal.aborted) this.finishCopyTask("cancelled", "已取消复制");
      else this.failCopyTask(error);
    }
  }

  private resourcePath(asset: ImageAsset): string {
    const file = this.app.vault.getAbstractFileByPath(asset.filePath);
    return file instanceof TFile ? this.app.vault.getResourcePath(file) : "";
  }

  private async createCopyPlan(signal: AbortSignal, excludedSources = new Set<string>()): Promise<CopyPlan> {
    const sources = extractMarkdownImageSources(this.previewMarkdown);
    const images = [];
    for (let index = 0; index < sources.length; index += 1) {
      if (signal.aborted) throw new DOMException("复制已取消", "AbortError");
      const source = sources[index];
      if (excludedSources.has(source)) continue;
      this.copyProgress = `正在检查图片 ${index + 1}/${sources.length} · ${source}`;
      this.render();
      const file = /^(https?:|data:image\/)/i.test(source)
        ? null
        : this.app.metadataCache.getFirstLinkpathDest(source, this.previewFilePath || this.notePath);
      if (!(file instanceof TFile)) {
        images.push({
          source,
          sha256: "0".repeat(64),
          inspection: {
            mimeType: null,
            byteLength: 0,
            complete: false,
            animated: false,
            extensionMismatch: false,
            mimeMismatch: false,
            issues: ["远程图片或 Vault 中不存在的图片不能直接内嵌。"],
          },
          articleIndex: index + 1,
          articleTotal: sources.length,
        });
        continue;
      }
      const bytes = await this.app.vault.readBinary(file);
      if (signal.aborted) throw new DOMException("复制已取消", "AbortError");
      images.push({
        source,
        sha256: createHash("sha256").update(Buffer.from(bytes)).digest("hex"),
        inspection: inspectImage(bytes, { fileName: file.name }),
        articleIndex: index + 1,
        articleTotal: sources.length,
      });
      await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    }
    const baseHtml = this.renderCopyHtml(new Map(), false, excludedSources);
    const layoutLabel = this.plugin.themeService.listThemes()
      .find(item => item.id === this.previewTheme)?.name ?? this.previewTheme;
    return buildCopyPlan({
      articleCharacters: [...new Intl.Segmenter("zh", { granularity: "grapheme" }).segment(markdownToPlainText(this.previewMarkdown))].length,
      layoutLabel,
      baseHtmlBytes: Buffer.byteLength(baseHtml, "utf8"),
      images,
    });
  }

  private renderCopyHtml(replacements: Map<string, string>, textOnly: boolean, excludedSources = new Set<string>()): string {
    const html = this.plugin.themeService.render(
      this.previewSourceMarkdown,
      this.previewTheme,
      source => excludedSources.has(source) ? `writex-excluded:${encodeURIComponent(source)}` : replacements.get(source) ?? source,
      layoutForNote(this.plugin.getNoteState(this.notePath), this.notePath),
    ).html;
    const withoutExcluded = html.replace(/<img\b[^>]*writex-excluded:[^>]*>/gi, "");
    return textOnly ? withoutExcluded.replace(/<img\b[^>]*>/gi, "") : withoutExcluded;
  }

  private async executeCopyChoice(choice: CopyChoice, plan: CopyPlan): Promise<void> {
    try {
      if (choice === "inline") await this.copyInline(plan);
      else if (choice === "text-only") await this.copyTextOnly();
      else if (choice === "optimize") await this.optimizeThenCopy(plan);
      else if (choice === "exclude") await this.copyWithoutBrokenImages(plan);
      else await this.copyViaRelay(plan);
    } catch (error) {
      if (this.copyController?.signal.aborted) this.finishCopyTask("cancelled", "已取消复制");
      else this.failCopyTask(error);
    }
  }

  private async copyWithoutBrokenImages(plan: CopyPlan): Promise<void> {
    const excluded = new Set(plan.excludableImages.map(image => image.source));
    const reduced = await this.createCopyPlan(this.copyController!.signal, excluded);
    if (reduced.canDirectCopy) await this.copyInline(reduced, new Map(), excluded);
    else if (reduced.images.some(image => image.path.startsWith("optimize"))) await this.optimizeThenCopy(reduced, excluded);
    else throw new Error("排除异常图片后仍不能安全复制；请优化剩余图片、使用 Relay 或只复制文字。");
    const labels = plan.excludableImages.map(image => image.problem.articleLabel ?? image.source).join("、");
    this.copyProgress = `已排除异常图片：${labels}`;
    this.render();
    new Notice(`已排除异常图片：${labels}；原笔记未修改。`);
  }

  private async copyInline(
    plan: CopyPlan,
    byteOverrides: Map<string, { bytes: ArrayBuffer; mimeType: string }> = new Map(),
    excludedSources = new Set<string>(),
  ): Promise<void> {
    if (!plan.canDirectCopy) throw new Error("当前 CopyPlan 超过内嵌预算，不能直接复制。");
    this.copyTaskState = "rendering";
    const replacements = new Map<string, string>();
    for (let index = 0; index < plan.images.length; index += 1) {
      this.assertCopyActive();
      const planned = plan.images[index];
      if (planned.path !== "inline") throw new Error(`图片未通过内嵌预算：${planned.source}`);
      this.copyProgress = `正在准备安全内嵌 ${index + 1}/${plan.images.length} · ${planned.source}`;
      this.render();
      const override = byteOverrides.get(planned.source);
      const file = override ? null : this.app.metadataCache.getFirstLinkpathDest(planned.source, this.previewFilePath || this.notePath);
      if (!override && !(file instanceof TFile)) throw new Error(`准备内嵌时找不到图片：${planned.source}`);
      const bytes = override?.bytes ?? await this.app.vault.readBinary(file as TFile);
      this.assertCopyActive();
      const currentHash = createHash("sha256").update(Buffer.from(bytes)).digest("hex");
      if (currentHash !== planned.sha256) throw new Error(`图片在预检后发生变化：${planned.source}`);
      // The plan has already bounded both each image and the complete clipboard payload.
      replacements.set(planned.source, `data:${override?.mimeType ?? planned.mimeType};base64,${Buffer.from(bytes).toString("base64")}`);
      await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    }
    await this.writeCopyHtml(this.renderCopyHtml(replacements, false, excludedSources));
  }

  private async copyTextOnly(): Promise<void> {
    this.copyTaskState = "rendering";
    this.copyProgress = "正在移除图片并保留文字排版";
    this.render();
    await this.writeCopyHtml(this.renderCopyHtml(new Map(), true));
  }

  private async optimizeThenCopy(plan: CopyPlan, excludedSources = new Set<string>()): Promise<void> {
    this.assertCopyActive();
    this.copyTaskState = "optimizing";
    const optimizedInputs = [];
    const overrides = new Map<string, { bytes: ArrayBuffer; mimeType: string }>();
    const gifCount = plan.images.filter(image => image.path === "optimize-gif").length;
    const baseHtmlBytes = Buffer.byteLength(this.renderCopyHtml(new Map(), false, excludedSources), "utf8");
    const estimatedStaticBase64 = plan.images
      .filter(image => image.path !== "optimize-gif")
      .reduce((sum, image) => sum + 4 * Math.ceil(Math.min(image.byteLength, 900 * 1024) / 3), 0);
    const targetGifBytes = gifCount
      ? Math.min(5 * 1024 * 1024, Math.max(1024 * 1024, Math.floor((COPY_HTML_BUDGET_BYTES - baseHtmlBytes - estimatedStaticBase64) * 0.72 / gifCount)))
      : 5 * 1024 * 1024;
    for (let index = 0; index < plan.images.length; index += 1) {
      this.assertCopyActive();
      const planned = plan.images[index];
      this.copyProgress = `正在优化图片 ${index + 1}/${plan.images.length} · ${planned.source}`;
      this.render();
      const file = this.app.metadataCache.getFirstLinkpathDest(planned.source, this.previewFilePath || this.notePath);
      if (!(file instanceof TFile)) throw new Error(`优化阶段找不到图片：${planned.source}`);
      let bytes = await this.app.vault.readBinary(file);
      this.assertCopyActive();
      let inspection = inspectImage(bytes, { fileName: file.name });
      let mimeType = inspection.mimeType;
      if (!mimeType || !inspection.complete) throw new Error(`优化阶段发现图片损坏：${planned.source}`);
      if (planned.path === "optimize-gif") {
        try {
          const absolutePath = join(this.plugin.getVaultBasePath(), file.path);
          const result = await optimizeAnimatedGif(
            absolutePath,
            inspection,
            targetGifBytes,
            this.copyController!.signal,
            (profile, profileIndex, total) => {
              this.copyProgress = `正在优化 GIF ${index + 1}/${plan.images.length} · 方案 ${profileIndex}/${total} · ${profile.width}px / ${profile.fps}fps / ${profile.colors} 色`;
              this.render();
            },
          );
          this.assertCopyActive();
          bytes = result.bytes;
          mimeType = "image/gif";
          inspection = inspectImage(bytes, { fileName: "optimized.gif", declaredMime: mimeType });
          const summary = `${result.profile.width}px · ${result.profile.fps} fps · ${result.profile.colors} 色 · ${formatBytes(bytes.byteLength)}`;
          await this.plugin.storeOptimizedGif(this.notePath, bytes, file.path, summary);
        } catch (error) {
          throw imageStageError("优化 GIF", planned.source, error);
        }
      } else if (planned.path === "optimize-static") {
        const targetMime = inspection.hasAlpha ? "image/png" : "image/jpeg";
        try {
          bytes = await convertForWeChat(bytes, inspection, targetMime, 900 * 1024);
          this.assertCopyActive();
        } catch (error) {
          if (this.copyController?.signal.aborted) throw error;
          throw imageStageError("优化静态图片", planned.source, error);
        }
        mimeType = targetMime;
        inspection = inspectImage(bytes, { fileName: uploadFileName(file.name, mimeType), declaredMime: mimeType });
      }
      if (planned.path === "blocked") throw new Error(`图片损坏，不能优化：${planned.source}`);
      const hash = createHash("sha256").update(Buffer.from(bytes)).digest("hex");
      optimizedInputs.push({ source: planned.source, sha256: hash, inspection });
      overrides.set(planned.source, { bytes, mimeType });
      await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    }
    const optimizedPlan = buildCopyPlan({
      articleCharacters: plan.articleCharacters,
      layoutLabel: plan.layoutLabel,
      baseHtmlBytes,
      images: optimizedInputs,
    });
    if (!optimizedPlan.canDirectCopy) {
      throw new Error(`图片优化后预计剪贴板仍为 ${formatBytes(optimizedPlan.estimatedClipboardHtmlBytes)}，未达到安全预算；请选择 Relay 或只复制文字。`);
    }
    await this.copyInline(optimizedPlan, overrides, excludedSources);
  }

  private async copyViaRelay(plan: CopyPlan): Promise<void> {
    this.assertCopyActive();
    if (plan.images.some(image => image.animated)) {
      throw new Error("动态 GIF 不能通过微信正文图片 API 保留动画；请先优化后走人工网页编辑器验收。");
    }
    const relayUrl = this.plugin.agentSettings.relayUrl.replace(/\/$/, "");
    const relay = await this.plugin.createWriteRelayClient();
    let binding = this.plugin.getRelayAccountBinding(relayUrl);
    if (!binding) {
      const identityConfirmed = await new Promise<boolean>(resolve => {
        new RelayIdentityConfirmModal(this.app, relayUrl, resolve).open();
      });
      if (!identityConfirmed) {
        this.finishCopyTask("cancelled", "已取消；未连接 Relay，未上传图片，未写入剪贴板");
        return;
      }
      this.assertCopyActive();
      this.copyTaskState = "checking";
      this.copyProgress = "正在读取 Relay 公众号身份（不上传图片）";
      this.render();
      const verified = await relay.verify();
      this.assertCopyActive();
      binding = {
        relayUrl,
        accountId: verified.accountId,
        accountName: verified.accountName,
        verifiedAt: Date.now(),
      };
      await this.plugin.bindRelayAccount(binding);
      this.assertCopyActive();
    }
    const confirmed = await new Promise<boolean>(resolve => {
      new RelayCopyConfirmModal(this.app, binding!.accountName, plan.images.map(image => image.source), resolve).open();
    });
    if (!confirmed) {
      this.finishCopyTask("cancelled", "已取消；未上传图片，未写入剪贴板");
      return;
    }
    this.copyTaskState = "uploading";
    const replacements = new Map<string, string>();
    for (let index = 0; index < plan.images.length; index += 1) {
      this.assertCopyActive();
      const planned = plan.images[index];
      const cached = this.plugin.getCachedWeChatImage(relayUrl, binding.accountId, planned.sha256);
      if (cached) {
        replacements.set(planned.source, cached.url);
        this.copyProgress = `已使用本地微信图片缓存 ${index + 1}/${plan.images.length} · ${planned.source}`;
        this.render();
        continue;
      }
      this.copyProgress = `正在准备公众号图片 ${index + 1}/${plan.images.length} · ${planned.source}`;
      this.render();
      const file = this.app.metadataCache.getFirstLinkpathDest(planned.source, this.previewFilePath || this.notePath);
      if (!(file instanceof TFile)) throw new Error(`Relay 准备阶段找不到图片：${planned.source}`);
      let bytes = await this.app.vault.readBinary(file);
      this.assertCopyActive();
      let inspection = inspectImage(bytes, { fileName: file.name });
      if (!inspection.mimeType || !inspection.complete) throw new Error(`Relay 准备阶段发现图片损坏：${planned.source}`);
      const imagePlan = planWeChatImage(inspection, "content");
      if (imagePlan.status === "blocked" || imagePlan.animationLoss) {
        throw new Error(`微信正文图片 API 无法处理：${planned.source} · ${imagePlan.reason ?? "不支持该图片"}`);
      }
      let mimeType = inspection.mimeType;
      if (imagePlan.status === "convert") {
        mimeType = imagePlan.targetMime === "image/png" ? "image/png" : "image/jpeg";
        try {
          bytes = await convertForWeChat(bytes, inspection, mimeType, 1024 * 1024);
          this.assertCopyActive();
        } catch (error) {
          if (this.copyController?.signal.aborted) throw error;
          throw imageStageError("规范化公众号图片", planned.source, error);
        }
        inspection = inspectImage(bytes, { fileName: uploadFileName(file.name, mimeType), declaredMime: mimeType });
      }
      if (!inspection.complete || !["image/jpeg", "image/png"].includes(mimeType) || bytes.byteLength >= 1024 * 1024) {
        throw new Error(`图片规范化后仍不符合微信要求：${planned.source}`);
      }
      const uploadSha256 = createHash("sha256").update(Buffer.from(bytes)).digest("hex");
      this.copyProgress = `正在上传公众号图片 ${index + 1}/${plan.images.length} · ${planned.source}`;
      this.render();
      let result;
      try {
        result = await relay.uploadAsset({
          kind: "content",
          fileName: uploadFileName(file.name, mimeType),
          mimeType,
          sha256: uploadSha256,
          idempotencyKey: assetIdempotencyKey("content", uploadSha256),
          bytes,
        });
      } catch (error) {
        throw imageStageError("上传公众号图片", planned.source, error);
      }
      this.assertCopyActive();
      if (!result.url) throw new Error(`Relay 未返回微信正文图片 URL：${planned.source}`);
      replacements.set(planned.source, result.url);
      try {
        await this.plugin.cacheWeChatImage({
          sourceSha256: planned.sha256,
          uploadSha256,
          url: result.url,
          accountId: binding.accountId,
          relayUrl,
          cachedAt: Date.now(),
        });
      } catch (error) {
        throw imageStageError("保存公众号图片缓存", planned.source, error);
      }
    }
    const html = this.renderCopyHtml(replacements, false);
    if (Buffer.byteLength(html, "utf8") >= 1024 * 1024) {
      throw new Error(`Relay 图片已准备，但最终 HTML 为 ${formatBytes(Buffer.byteLength(html, "utf8"))}，超过 1 MB，未写入剪贴板。`);
    }
    await this.writeCopyHtml(html);
  }

  private async writeCopyHtml(html: string): Promise<void> {
    this.assertCopyActive();
    this.copyTaskState = "writing";
    this.copyProgress = "正在写入剪贴板";
    this.render();
    const plain = markdownToPlainText(this.previewMarkdown);
    try {
      const electron = require("electron") as {
        clipboard: { write(data: { html: string; text: string }): void };
      };
      electron.clipboard.write({ html, text: plain });
    } catch {
      await navigator.clipboard.writeText(plain);
      throw new Error("当前环境只支持纯文本剪贴板；已复制纯文本，未写入富文本 HTML。");
    }
    const size = Buffer.byteLength(html, "utf8");
    this.finishCopyTask("done", `已复制，HTML ${formatBytes(size)}；请到公众号后台确认正文与图片真实出现`);
    new Notice(`已复制微信格式 · HTML ${formatBytes(size)}。粘贴成功仍需在公众号后台确认。`);
  }

  private assertCopyActive(): void {
    if (!this.copyController || this.copyController.signal.aborted) throw new DOMException("复制已取消", "AbortError");
  }

  private cancelCopyTask(): void {
    if (!this.copyController || this.copyController.signal.aborted) return;
    this.copyController.abort();
    this.copyProgress = "正在取消复制…";
    this.render();
  }

  private finishCopyTask(state: CopyTaskState, progress: string): void {
    this.copyTaskState = state;
    this.copyProgress = progress;
    this.copyController = null;
    this.render();
  }

  private failCopyTask(error: unknown): void {
    const message = errorMessage(error);
    this.finishCopyTask("failed", `复制失败 · ${message}`);
    new Notice(message);
  }

  private attachPreviewScrollSync(article: HTMLElement): void {
    const view = this.plugin.findMarkdownView(this.notePath);
    const scroller = view?.containerEl.querySelector<HTMLElement>(".cm-scroller") ?? null;
    if (!scroller) return;
    this.editorScroller = scroller;
    const sync = (source: HTMLElement, target: HTMLElement): void => {
      if (this.syncingScroll) return;
      const sourceRange = source.scrollHeight - source.clientHeight;
      const ratio = sourceRange > 0 ? source.scrollTop / sourceRange : 0;
      this.previewScrollRatio = Math.min(1, Math.max(0, ratio));
      const targetRange = target.scrollHeight - target.clientHeight;
      this.syncingScroll = true;
      target.scrollTop = this.previewScrollRatio * Math.max(0, targetRange);
      window.requestAnimationFrame(() => { this.syncingScroll = false; });
    };
    article.onscroll = () => sync(article, scroller);
    this.editorScrollListener = () => sync(scroller, article);
    scroller.addEventListener("scroll", this.editorScrollListener, { passive: true });
    window.setTimeout(() => {
      article.scrollTop = this.previewScrollRatio * Math.max(0, article.scrollHeight - article.clientHeight);
    }, 0);
  }

  private detachPreviewScrollSync(): void {
    if (this.editorScroller && this.editorScrollListener) {
      this.editorScroller.removeEventListener("scroll", this.editorScrollListener);
    }
    this.editorScroller = null;
    this.editorScrollListener = null;
  }

  private isPreviewThemeReady(): boolean {
    if (!this.notePath) return false;
    if (this.compactPreviewPending) return false;
    try {
      this.plugin.themeService.getTheme(this.plugin.getNoteState(this.notePath).themeId ?? "default");
      return true;
    } catch {
      return false;
    }
  }

  private resetPreviewState(): void {
    this.previewLoadGeneration += 1;
    this.previewStale = false;
    this.previewMarkdown = "";
    this.previewSourceMarkdown = "";
    this.previewFilePath = "";
    this.previewUpdatedAt = "未刷新";
    this.previewHtml = "";
    this.previewRenderError = "";
  }

  private armImageDrag(start: PointerEvent, card: HTMLElement, asset: ImageAsset): void {
    if (start.button !== 0) return;
    this.clearImageDropHandlers?.();
    const ownerDocument = card.ownerDocument;
    let moved = false;
    let ghost: HTMLElement | null = null;
    let ghostStatus: HTMLElement | null = null;
    const isMarkdownPoint = (clientX: number, clientY: number): boolean => {
      return this.app.workspace.getLeavesOfType("markdown").some(leaf => {
        if (!(leaf.view instanceof MarkdownView) || leaf.view.file?.path !== this.notePath) return false;
        const rect = leaf.view.containerEl.getBoundingClientRect();
        return clientX >= rect.left && clientX <= rect.right
          && clientY >= rect.top && clientY <= rect.bottom;
      });
    };
    const showGhost = (event: PointerEvent): void => {
      if (!ghost) {
        ghost = ownerDocument.body.createDiv({ cls: "oa-image-drag-ghost", attr: { "aria-hidden": "true" } });
        ghost.createEl("img", { attr: { src: this.resourcePath(asset), alt: "" } });
        ghostStatus = ghost.createSpan({ text: "拖到正文" });
      }
      const overEditor = isMarkdownPoint(event.clientX, event.clientY);
      ghost.toggleClass("is-over-editor", overEditor);
      ghostStatus?.setText(overEditor ? "松手插入正文" : "拖到正文");
      ghost.style.transform = `translate3d(${event.clientX + 14}px, ${event.clientY + 14}px, 0) rotate(-2deg)`;
    };
    const move = (event: PointerEvent): void => {
      if (event.pointerId !== start.pointerId) return;
      if (!moved && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 6) return;
      moved = true;
      card.addClass("is-dragging");
      event.preventDefault();
      showGhost(event);
    };
    const finish = (event: PointerEvent): void => {
      if (event.pointerId !== start.pointerId) return;
      this.clearImageDropHandlers?.();
      if (moved && event.type === "pointerup" && isMarkdownPoint(event.clientX, event.clientY)) {
        event.preventDefault();
        void this.plugin.insertImage(this.notePath, asset).catch(error => new Notice(errorMessage(error)));
      }
      window.setTimeout(() => card.removeClass("is-dragging"), 0);
    };
    // ponytail: custom pointer tracking avoids Electron dropping native `drop`
    // events while preserving the ordinary single-click card action.
    ownerDocument.addEventListener("pointermove", move, true);
    ownerDocument.addEventListener("pointerup", finish, true);
    ownerDocument.addEventListener("pointercancel", finish, true);
    this.clearImageDropHandlers = () => {
      ownerDocument.removeEventListener("pointermove", move, true);
      ownerDocument.removeEventListener("pointerup", finish, true);
      ownerDocument.removeEventListener("pointercancel", finish, true);
      ghost?.remove();
      ghost = null;
      this.clearImageDropHandlers = null;
    };
  }
}
