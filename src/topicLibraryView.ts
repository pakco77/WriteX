import { ItemView, Menu, Modal, Notice, TFile, WorkspaceLeaf, setIcon, setTooltip } from "obsidian";
import type ObsidianAgentPlugin from "./main";
import { groupTopicsByCreatedAt } from "./topics";
import { saveQuickTopicInput, searchDraftForTopicActivation, shouldSaveQuickTopicOnKey, shouldScrollFocusedTopic } from "./topicLibraryController";
import type { TopicDecisionValue, TopicIdea } from "./types";

export const TOPIC_LIBRARY_VIEW_TYPE = "writex-topic-library-view";

interface TopicLibraryActivation {
  focusedTopicId?: string;
  candidateTargetPath?: string;
}

export class TopicLibraryView extends ItemView {
  private focusedTopicId = "";
  private candidateTargetPath = "";
  private quickDraft = "";
  private searchDraft = "";
  private saving = false;
  private decisionFilter: "all" | TopicDecisionValue = "all";
  private topicCountEl: HTMLElement | null = null;
  private cardsEl: HTMLElement | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: ObsidianAgentPlugin) {
    super(leaf);
  }

  override getViewType(): string { return TOPIC_LIBRARY_VIEW_TYPE; }
  override getDisplayText(): string { return "WriteX 选题库"; }
  override getIcon(): string { return "lightbulb"; }

  override async onOpen(): Promise<void> {
    this.contentEl.addClass("oa-topic-library-view");
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (file instanceof TFile && oldPath === this.candidateTargetPath) {
        this.candidateTargetPath = file.path;
        this.render();
      }
    }));
    this.render();
  }

  setActivation(activation: TopicLibraryActivation): void {
    if (activation.focusedTopicId) {
      this.focusedTopicId = activation.focusedTopicId;
      this.searchDraft = searchDraftForTopicActivation(this.searchDraft, activation.focusedTopicId);
    }
    if (activation.candidateTargetPath) this.candidateTargetPath = activation.candidateTargetPath;
    else if (!this.candidateTargetPath) {
      const active = this.app.workspace.getActiveFile();
      if (active instanceof TFile && active.extension === "md") this.candidateTargetPath = active.path;
    }
    this.render();
  }

  private settingsOpen = false;

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("wx-tlib");
    const header = root.createDiv({ cls: "oa-topic-page-header wx-tlib-header" });
    header.createEl("h2", { text: "选题库" });
    this.topicCountEl = header.createEl("span", { cls: "wx-tlib-count", text: `${this.plugin.data.topics.length}` });
    const intro = header.createSpan({ cls: "wx-tlib-info" });
    setIcon(intro, "info");
    setTooltip(intro, "选题保存在本地。一个选题可关联一篇 Markdown 笔记。", { placement: "bottom" });

    const capture = root.createDiv({ cls: "wx-tlib-capture" });
    const quick = capture.createEl("input", { cls: "oa-topic-quick-input", attr: { type: "text", maxlength: "120", placeholder: "想到什么，回车收住……", "aria-label": "快速记录选题" } });
    quick.value = this.quickDraft;
    quick.disabled = this.saving;
    quick.oninput = () => { this.quickDraft = quick.value; };
    quick.onkeydown = event => {
      if (shouldSaveQuickTopicOnKey(event.key, event.isComposing)) { event.preventDefault(); void this.saveQuickTopic(quick); }
    };
    const searchBox = capture.createDiv({ cls: "wx-tlib-search" });
    setIcon(searchBox.createSpan({ cls: "wx-tlib-search-icon" }), "search");
    const search = searchBox.createEl("input", { cls: "oa-topic-search-input", attr: { type: "search", placeholder: "搜索标题或来源", "aria-label": "搜索选题" } });
    search.value = this.searchDraft;
    search.oninput = () => { this.searchDraft = search.value; this.renderCards(); };

    const bar = root.createDiv({ cls: "oa-topic-page-controls wx-tlib-bar" });
    const group = bar.createDiv({ cls: "wx-pills", attr: { role: "group", "aria-label": "选题决定" } });
    for (const value of ["all", "adopt", "defer", "dismiss"] as const) {
      const selected = this.decisionFilter === value;
      const pill = group.createEl("button", {
        cls: `wx-pill${selected ? " is-on" : ""}`,
        text: value === "all" ? "全部" : decisionLabel(value),
        attr: { type: "button", "aria-pressed": String(selected) },
      });
      pill.onclick = () => { this.decisionFilter = value; this.render(); };
    }
    bar.createDiv({ cls: "wx-grow" });
    const toggle = bar.createEl("button", { cls: `wx-tlib-settings${this.settingsOpen ? " is-on" : ""}`, attr: { type: "button", "aria-expanded": String(this.settingsOpen) } });
    setIcon(toggle.createSpan(), "sliders-horizontal");
    toggle.createSpan({ text: this.targetFile()?.basename ?? "选择关联文章" });
    toggle.onclick = () => { this.settingsOpen = !this.settingsOpen; this.render(); };
    if (this.settingsOpen) this.renderSettings(root);

    this.cardsEl = root.createDiv({ cls: "oa-topic-card-host" });
    this.renderCards();
  }

  private renderSettings(root: HTMLElement): void {
    const panel = root.createDiv({ cls: "wx-tlib-panel" });
    const targetRow = panel.createDiv({ cls: "oa-topic-target-row wx-tlib-row" });
    targetRow.createEl("label", { cls: "wx-tlib-label", text: "关联已有文章", attr: { for: "writex-topic-target" } });
    const target = targetRow.createEl("select", { attr: { id: "writex-topic-target", "aria-label": "选择关联文章" } });
    target.createEl("option", { value: "", text: "卡片上点「关联」时挂到这篇…" });
    for (const file of this.app.vault.getMarkdownFiles().sort((a, b) => a.path.localeCompare(b.path))) target.createEl("option", { value: file.path, text: file.path });
    target.value = this.targetFile() ? this.candidateTargetPath : "";
    target.onchange = () => { this.candidateTargetPath = target.value; this.render(); };
  }

  private renderCards(): void {
    const cardsEl = this.cardsEl;
    if (!cardsEl) return;
    cardsEl.empty();
    this.topicCountEl?.setText(`${this.plugin.data.topics.length}`);
    const visible = this.visibleTopics();
    if (!visible.length) {
      const empty = cardsEl.createDiv({ cls: "oa-topic-empty" });
      const icon = empty.createSpan(); setIcon(icon, "lightbulb");
      empty.createEl("strong", { text: this.plugin.data.topics.length ? "没有匹配的选题。" : "一句话就够，先把它收住。" });
      return;
    }
    const cards = cardsEl.createDiv({ cls: "oa-topic-card-groups" });
    const group = (label: string, topics: TopicIdea[]): void => {
      const title = cards.createDiv({ cls: "oa-topic-group-title wx-tlib-group" });
      title.createSpan({ text: label });
      title.createSpan({ cls: "wx-tlib-group-count", text: `${topics.length}` });
      const grid = cards.createDiv({ cls: "oa-topic-card-grid wx-tlib-grid" });
      for (const topic of topics) this.renderTopicCard(grid, topic);
    };
    for (const item of groupTopicsByCreatedAt(visible)) group(item.label, item.topics);
  }

  private visibleTopics(): TopicIdea[] {
    const needle = this.searchDraft.trim().toLocaleLowerCase();
    return this.plugin.data.topics.filter(topic => {
      if (this.decisionFilter !== "all" && topic.decision?.value !== this.decisionFilter) return false;
      return !needle || `${topic.title}\n${this.sourceLabel(topic)}\n${topic.articleNotePath ?? ""}`.toLocaleLowerCase().includes(needle);
    });
  }

  private renderTopicCard(grid: HTMLElement, topic: TopicIdea): void {
    const card = grid.createDiv({ cls: "oa-topic-card wx-tcard" });
    card.toggleClass("is-focused", topic.id === this.focusedTopicId);
    const top = card.createDiv({ cls: "wx-tcard-top" });
    const article = topic.articleNotePath ? this.app.vault.getAbstractFileByPath(topic.articleNotePath) : null;
    if (topic.decision) {
      top.createSpan({ cls: `wx-tcard-badge is-${topic.decision.value}`, text: decisionLabel(topic.decision.value) });
    }
    const published = topic.status === "done" || Boolean(topic.articleNotePath && this.plugin.isPublished(topic.articleNotePath));
    top.createSpan({ cls: "wx-tcard-badge is-writing", text: published ? "已发布" : article instanceof TFile ? "在写" : "待写" });
    card.createDiv({ cls: "wx-tcard-title", text: topic.title });
    const meta = card.createDiv({ cls: "wx-tcard-meta" });
    meta.createSpan({ cls: "wx-tcard-source", text: this.sourceLabel(topic) });
    const created = new Date(topic.createdAt);
    meta.createEl("time", { text: `${created.getMonth() + 1}/${created.getDate()}`, attr: { title: created.toLocaleString() } });
    const actions = card.createDiv({ cls: "oa-topic-card-actions wx-tcard-actions" });
    const write = actions.createEl("button", { cls: "wx-sbtn is-primary", text: article instanceof TFile ? "继续" : "开写", attr: { type: "button", title: article instanceof TFile ? "继续写作" : "新建文章" } });
    write.onclick = async () => {
      const targetPath = article instanceof TFile ? "" : this.plugin.getTopicArticleTargetPath(topic.id);
      if (!(article instanceof TFile) && !window.confirm(`将创建：${targetPath}\n\n在 Obsidian 打开新建的 Markdown 笔记。继续吗？`)) return;
      write.disabled = true;
      try {
        const file = article instanceof TFile ? article : await this.plugin.createTopicArticle(topic.id, targetPath);
        const open = this.plugin.findMarkdownView(file.path);
        if (open) await this.app.workspace.revealLeaf(open.leaf);
        else await this.app.workspace.getLeaf("tab").openFile(file);
        this.renderCards();
      } catch (error) { new Notice(errorMessage(error)); }
      finally { write.disabled = false; }
    };
    const link = actions.createEl("button", { cls: "wx-sbtn", text: "关联", attr: { type: "button", title: "关联已有文章" } });
    link.onclick = async () => {
      const target = this.targetFile();
      if (!target) { new Notice("请选择要关联的文章。"); this.settingsOpen = true; this.render(); return; }
      link.disabled = true;
      try { await this.plugin.associateTopicArticle(topic.id, target.path); this.render(); }
      catch (error) { new Notice(errorMessage(error)); }
      finally { link.disabled = false; }
    };
    const more = actions.createEl("button", { cls: "wx-sbtn is-icon", attr: { type: "button", "aria-label": `更多操作：${topic.title}`, title: "更多" } });
    setIcon(more, "more-horizontal");
    more.onclick = event => { event.stopPropagation(); this.openTopicMenu(event, topic); };
    if (shouldScrollFocusedTopic(topic.id, this.focusedTopicId)) window.setTimeout(() => card.scrollIntoView({ block: "nearest" }), 0);
  }

  private sourceLabel(topic: TopicIdea): string {
    if (!topic.sourceNotePath) return topic.sourceKind === "chat" ? "历史记录" : "手动记录";
    const file = this.app.vault.getAbstractFileByPath(topic.sourceNotePath);
    return file instanceof TFile ? (topic.sourceKind === "chat" ? `历史记录 · ${file.basename}` : `来自 ${file.basename}`) : "来源已移动或删除";
  }

  private targetFile(): TFile | null {
    const file = this.app.vault.getAbstractFileByPath(this.candidateTargetPath);
    return file instanceof TFile && file.extension === "md" ? file : null;
  }

  private async saveQuickTopic(input: HTMLInputElement): Promise<void> {
    if (this.saving) return;
    await saveQuickTopicInput({
      input,
      currentDraft: () => this.quickDraft,
      save: title => this.plugin.saveManualTopic(title).then(() => undefined),
      clearDraft: () => { this.quickDraft = ""; },
      refreshCards: () => this.renderCards(),
      reportError: error => new Notice(errorMessage(error)),
      setSaving: value => { this.saving = value; },
    });
  }

  private openTopicMenu(event: MouseEvent, topic: TopicIdea): void {
    const source = topic.sourceNotePath ? this.app.vault.getAbstractFileByPath(topic.sourceNotePath) : null;
    const menu = new Menu();
    menu.addItem(item => item.setTitle("改标题").setIcon("pencil").onClick(() => this.editTitle(topic)));
    menu.addItem(item => item.setTitle("记录决定").setIcon("message-square-text").onClick(() => this.editDecision(topic)));
    if (source instanceof TFile) menu.addItem(item => item.setTitle("打开来源").setIcon("file-text").onClick(() => void this.plugin.openTopicSource(topic.id).catch(error => new Notice(errorMessage(error)))));
    menu.addSeparator();
    menu.addItem(item => item.setTitle("删除").setIcon("trash-2").onClick(() => new TopicDeleteConfirmModal(this.app, topic.title, async () => {
      await this.plugin.deleteTopic(topic.id); this.render();
    }).open()));
    menu.showAtMouseEvent(event);
  }

  private editTitle(topic: TopicIdea): void {
    new TopicRenameModal(this.app, topic.title, async value => { await this.plugin.renameTopic(topic.id, value); this.render(); }).open();
  }

  private editDecision(topic: TopicIdea): void {
    new TopicDecisionModal(this.app, topic, {
      save: (value, reason, correction) => this.plugin.setTopicDecision(topic.id, value, reason, correction),
      clear: () => this.plugin.clearTopicDecision(topic.id),
      done: () => this.render(),
    }).open();
  }
}

class TopicDeleteConfirmModal extends Modal {
  constructor(app: import("obsidian").App, private readonly title: string, private readonly confirm: () => Promise<void>) { super(app); }
  override onOpen(): void {
    this.setTitle("删除选题？");
    this.contentEl.createEl("p", { text: `“${this.title}”将从本地选题库删除，保留来源笔记和文章正文。` });
    const actions = this.contentEl.createDiv({ cls: "oa-topic-delete-actions" });
    actions.createEl("button", { text: "取消", attr: { type: "button" } }).onclick = () => this.close();
    const remove = actions.createEl("button", { cls: "mod-warning", text: "删除", attr: { type: "button" } });
    remove.onclick = async () => { remove.disabled = true; try { await this.confirm(); this.close(); } catch (error) { remove.disabled = false; new Notice(errorMessage(error)); } };
  }
}

class TopicRenameModal extends Modal {
  constructor(app: import("obsidian").App, private readonly title: string, private readonly save: (value: string) => Promise<void>) { super(app); }
  override onOpen(): void {
    this.setTitle("改标题");
    const input = this.contentEl.createEl("input", { attr: { type: "text", value: this.title, maxlength: "120", "aria-label": "选题标题" } });
    const actions = this.contentEl.createDiv({ cls: "oa-topic-delete-actions" });
    actions.createEl("button", { text: "取消", attr: { type: "button" } }).onclick = () => this.close();
    const confirm = actions.createEl("button", { cls: "mod-cta", text: "保存", attr: { type: "button" } });
    confirm.onclick = async () => { confirm.disabled = true; try { await this.save(input.value); this.close(); } catch (error) { confirm.disabled = false; new Notice(errorMessage(error)); } };
    window.setTimeout(() => { input.focus(); input.select(); }, 0);
  }
}

class TopicDecisionModal extends Modal {
  constructor(
    app: import("obsidian").App,
    private readonly topic: TopicIdea,
    private readonly actions: {
      save: (value: TopicDecisionValue, reason: string, correction: string) => Promise<void>;
      clear: () => Promise<void>;
      done: () => void;
    },
  ) { super(app); }

  override onOpen(): void {
    this.modalEl.addClass("oa-topic-decision-modal");
    this.setTitle("记录你的决定");
    this.contentEl.createEl("p", { text: "标记为「放弃」的选题从侧栏隐藏，选题库保留记录。" });
    const decision = this.contentEl.createEl("select", { attr: { "aria-label": "选题决定" } });
    ([['adopt', '采用'], ['defer', '暂缓'], ['dismiss', '放弃']] as const).forEach(([value, text]) => decision.createEl("option", { value, text }));
    decision.value = this.topic.decision?.value ?? "adopt";
    const reason = this.contentEl.createEl("textarea", { attr: { rows: "3", maxlength: "500", placeholder: "理由（可选）", "aria-label": "决定理由" } });
    reason.value = this.topic.decision?.reason ?? "";
    const correction = this.contentEl.createEl("textarea", { attr: { rows: "3", maxlength: "500", placeholder: "补充说明（可选）", "aria-label": "补充说明" } });
    correction.value = this.topic.decision?.correction ?? "";
    const actions = this.contentEl.createDiv({ cls: "oa-topic-delete-actions" });
    actions.createEl("button", { text: "取消", attr: { type: "button" } }).onclick = () => this.close();
    if (this.topic.decision) {
      const clear = actions.createEl("button", { text: "清除决定", attr: { type: "button" } });
      clear.onclick = async () => {
        clear.disabled = true;
        try { await this.actions.clear(); this.actions.done(); this.close(); }
        catch (error) { clear.disabled = false; new Notice(errorMessage(error)); }
      };
    }
    const save = actions.createEl("button", { cls: "mod-cta", text: "保存", attr: { type: "button" } });
    save.onclick = async () => {
      save.disabled = true;
      try { await this.actions.save(decision.value as TopicDecisionValue, reason.value, correction.value); this.actions.done(); this.close(); }
      catch (error) { save.disabled = false; new Notice(errorMessage(error)); }
    };
    window.setTimeout(() => decision.focus(), 0);
  }
}

function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function decisionLabel(value: TopicDecisionValue): string { return value === "adopt" ? "采用" : value === "defer" ? "暂缓" : "放弃"; }
