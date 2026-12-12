import { Notice, Menu, setIcon, setTooltip, TFile } from "obsidian";
import type ObsidianAgentPlugin from "./main";
import {
  COVER_STYLES,
  assessCoverCalm,
  coverCropRect,
  coverPrompt,
  deliveryWeek,
  removeMaterialCallouts,
  splitMaterialBlock,
  wrapCoverTitle,
  type CoverStyle,
} from "./articleFlow";
import { groupTopicsByCreatedAt } from "./topics";
import { GROWTH_STAGES, buildHeatmapGrid, countArticleChars, formatChars, growthSummary, publishedLog } from "./growth";
import { StyleKitModal } from "./styleKitModal";
import { VaultImageSuggestModal } from "./sync";
import { inspectImage } from "./images";
import type { StyleKitRecord, TopicIdea } from "./types";

export type WorkbenchTab = "home" | "stats" | "preview" | "cover" | "gallery";

export interface WorkbenchHost {
  notePath(): string;
  rerender(): void;
  switchTab(tab: WorkbenchTab): void;
  themeAccent(): string;
}

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
const DAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];

export class Workbench {
  private seenNote = "";
  private busy: { label: string; controller: AbortController } | null = null;
  private error = "";
  private showCoverGenerator = false;
  private coverStyle: CoverStyle = "留白插画";
  private coverRoute: "codex" | "openai" = "codex";
  private coverCalm: { calm: boolean; colors: number; edgeDensity: number } | null = null;
  private editGoal = false;
  private topicFilter: "all" | "todo" | "writing" | "done" = "all";
  private topicSearch = "";
  private editingTopicId = "";
  private selectedHeatmapDay = "";

  constructor(private readonly plugin: ObsidianAgentPlugin, private readonly host: WorkbenchHost) {}

  isBusy(): boolean { return Boolean(this.busy); }

  dispose(): void { this.busy?.controller.abort(); }

  render(tab: WorkbenchTab, container: HTMLElement): void {
    const path = this.host.notePath();
    if (path !== this.seenNote) this.resetForNote(path);
    if (tab === "home") return this.renderHome(container);
    if (tab === "stats") return this.renderStats(container);
    if (!path) {
      const empty = container.createDiv({ cls: "wx-empty" });
      empty.createEl("strong", { text: "先打开一篇 Markdown 笔记" });
      empty.createEl("p", { text: "或者在「选题」里挑一个选题，开始写这篇。" });
      return;
    }
    if (tab === "cover") this.renderCover(container, path);
  }

  tabBadge(tab: WorkbenchTab): { text: string; tone: "muted" | "warn" | "dot" } | null {
    if (tab === "home") {
      const count = this.plugin.data.topics.filter(topic => topic.decision?.value !== "dismiss" && !this.isTopicDone(topic)).length;
      return count ? { text: String(count), tone: "muted" } : null;
    }
    if (tab === "stats") {
      const path = this.host.notePath();
      if (path && this.plugin.isPublished(path)) return { text: "✓", tone: "muted" };
      return null;
    }
    return null;
  }

  sendTitle(path: string): string {
    return this.plugin.getArticle(path).title ?? "";
  }

  private resetForNote(path: string): void {
    this.busy?.controller.abort();
    this.seenNote = path;
    this.showCoverGenerator = false;
    this.error = "";
    this.coverCalm = null;
  }

  private raw(path: string): string {
    return this.plugin.findMarkdownView(path)?.editor.getValue() ?? "";
  }

  // 正文 = 去掉末尾 WriteX 素材区块后的部分；所有位置计算都基于它，区块始终在最后，偏移不受影响。
  private markdown(path: string): string {
    const raw = this.raw(path);
    const split = splitMaterialBlock(raw);
    return split.anchored ? split.body : removeMaterialCallouts(raw);
  }

  private title(path: string): string {
    return path.split("/").pop()?.replace(/\.md$/i, "") ?? "";
  }

  private async run(label: string, task: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.busy) { new Notice("上一个任务还在进行。"); return; }
    const controller = new AbortController();
    this.busy = { label, controller };
    this.error = "";
    this.host.rerender();
    try {
      await task(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) this.error = errorMessage(error);
    } finally {
      this.busy = null;
      this.host.rerender();
    }
  }

  private renderBusy(container: HTMLElement): boolean {
    if (this.busy) {
      const row = container.createDiv({ cls: "wx-busy" });
      row.createSpan({ cls: "wx-spin" });
      row.createSpan({ text: this.busy.label });
      const stop = row.createEl("button", { cls: "wx-link", text: "停止", attr: { type: "button" } });
      stop.onclick = () => this.busy?.controller.abort();
      return true;
    }
    if (this.error) {
      const row = container.createDiv({ cls: "wx-error" });
      row.createSpan({ text: this.error });
      const close = row.createEl("button", { cls: "wx-link", text: "知道了", attr: { type: "button" } });
      close.onclick = () => { this.error = ""; this.host.rerender(); };
    }
    return false;
  }

  // 简短的场景标题；细节收进 ⓘ，鼠标停上去才显示。
  private heading(container: HTMLElement, title: string, detail: string, right = ""): HTMLElement {
    const row = container.createDiv({ cls: "wx-heading" });
    row.createSpan({ cls: "wx-heading-title", text: title });
    this.info(row, detail);
    if (right) row.createSpan({ cls: "wx-heading-right", text: right });
    return row;
  }

  private info(container: HTMLElement, detail: string): HTMLElement {
    const icon = container.createSpan({ cls: "wx-info", attr: { "aria-label": detail, tabindex: "0", role: "img" } });
    setIcon(icon, "info");
    setTooltip(icon, detail, { placement: "bottom" });
    return icon;
  }

  private button(container: HTMLElement, text: string, onClick: () => void, cls = "", disabled = false): HTMLButtonElement {
    const button = container.createEl("button", { cls: `wx-btn ${cls}`.trim(), text, attr: { type: "button" } });
    button.disabled = disabled || Boolean(this.busy);
    button.onclick = onClick;
    return button;
  }

  // ---------------- 选题（纯本地极速看板） ----------------

  private isTopicWriting(topic: TopicIdea): boolean {
    if (!topic.articleNotePath) return false;
    return this.plugin.app.vault.getAbstractFileByPath(topic.articleNotePath) instanceof TFile && !this.isTopicDone(topic);
  }

  private isTopicDone(topic: TopicIdea): boolean {
    if (topic.status === "done") return true;
    if (topic.articleNotePath && Boolean(this.plugin.isPublished(topic.articleNotePath))) return true;
    return false;
  }

  private renderHome(container: HTMLElement): void {
    const root = container.createDiv({ cls: "wx-pane wx-topics-pane" });

    // 顶部一句话回车收录选题
    const capture = root.createDiv({ cls: "wx-capture" });
    const input = capture.createEl("input", {
      attr: {
        type: "text",
        maxlength: "120",
        placeholder: "想到什么选题，回车立即收住……",
        "aria-label": "记一个选题",
      },
    });
    input.onkeydown = event => {
      if (event.key !== "Enter" || event.isComposing || !input.value.trim()) return;
      const title = input.value.trim();
      input.value = "";
      void this.plugin.saveManualTopic(title, this.host.notePath() || undefined)
        .then(() => { new Notice("已记下选题（本地保存）"); this.host.rerender(); })
        .catch(error => new Notice(errorMessage(error)));
    };

    // 状态筛选与搜索
    const allTopics = this.plugin.data.topics.filter(topic => topic.decision?.value !== "dismiss");
    const todoCount = allTopics.filter(t => !this.isTopicWriting(t) && !this.isTopicDone(t)).length;
    const writingCount = allTopics.filter(t => this.isTopicWriting(t)).length;
    const doneCount = allTopics.filter(t => this.isTopicDone(t)).length;

    const filterRow = root.createDiv({ cls: "wx-topic-toolbar" });
    const pills = filterRow.createDiv({ cls: "wx-pills", attr: { role: "group", "aria-label": "选题状态筛选" } });
    for (const [id, label, count] of [
      ["all", "全部", allTopics.length],
      ["todo", "待写", todoCount],
      ["writing", "在写", writingCount],
      ["done", "已发", doneCount],
    ] as const) {
      const btn = pills.createEl("button", {
        cls: `wx-pill${this.topicFilter === id ? " is-on" : ""}`,
        text: `${label} ${count}`,
        attr: { type: "button", "aria-pressed": String(this.topicFilter === id) },
      });
      btn.onclick = () => { this.topicFilter = id; this.host.rerender(); };
    }

    if (allTopics.length > 5) {
      const searchWrap = root.createDiv({ cls: "wx-topic-search" });
      const searchInput = searchWrap.createEl("input", {
        attr: { type: "search", placeholder: "搜索选题标题或来源笔记…", "aria-label": "搜索选题" },
      });
      searchInput.value = this.topicSearch;
      searchInput.oninput = () => {
        this.topicSearch = searchInput.value;
        this.renderTopicGroups(listHost, allTopics);
      };
    }

    const listHost = root.createDiv({ cls: "wx-topic-groups" });
    this.renderTopicGroups(listHost, allTopics);
  }

  private renderTopicGroups(host: HTMLElement, allTopics: TopicIdea[]): void {
    host.empty();
    const query = this.topicSearch.trim().toLocaleLowerCase();
    const filtered = allTopics.filter(topic => {
      if (this.topicFilter === "todo" && (this.isTopicWriting(topic) || this.isTopicDone(topic))) return false;
      if (this.topicFilter === "writing" && !this.isTopicWriting(topic)) return false;
      if (this.topicFilter === "done" && !this.isTopicDone(topic)) return false;
      if (query && !`${topic.title} ${topic.sourceNotePath ?? ""} ${topic.articleNotePath ?? ""}`.toLocaleLowerCase().includes(query)) return false;
      return true;
    });

    if (!filtered.length) {
      const empty = host.createDiv({ cls: "wx-card wx-faint wx-pad" });
      empty.setText(allTopics.length ? "当前筛选下没有选题。" : "还没有选题。在上方输入框随手记一句，回车即可保存。");
      return;
    }

    for (const group of groupTopicsByCreatedAt(filtered)) {
      this.heading(host, group.label, "按记录时间分组，全部保存在本地 data.json。", `${group.topics.length}`);
      const card = host.createDiv({ cls: "wx-card wx-list" });
      for (const topic of group.topics) {
        this.renderSidebarTopicRow(card, topic);
      }
    }
  }

  private renderSidebarTopicRow(list: HTMLElement, topic: TopicIdea): void {
    const row = list.createDiv({ cls: "wx-row wx-topic-row" });
    if (this.editingTopicId === topic.id) {
      const input = row.createEl("input", {
        cls: "wx-input",
        attr: { type: "text", value: topic.title, maxlength: "120", "aria-label": "修改选题标题" },
      });
      const finish = (save: boolean): void => {
        if (this.editingTopicId !== topic.id) return;
        this.editingTopicId = "";
        if (!save || !input.value.trim() || input.value.trim() === topic.title) {
          this.host.rerender();
          return;
        }
        void this.plugin.renameTopic(topic.id, input.value.trim())
          .then(() => this.host.rerender())
          .catch(error => { new Notice(errorMessage(error)); this.host.rerender(); });
      };
      input.onkeydown = event => {
        if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); finish(true); }
        else if (event.key === "Escape") { event.preventDefault(); finish(false); }
      };
      input.onblur = () => finish(true);
      window.setTimeout(() => { input.focus(); input.select(); }, 0);
      return;
    }

    const articleFile = topic.articleNotePath ? this.plugin.app.vault.getAbstractFileByPath(topic.articleNotePath) : null;
    const hasArticle = articleFile instanceof TFile;
    const done = this.isTopicDone(topic);

    const main = row.createDiv({ cls: "wx-topic-main" });
    const titleLine = main.createDiv({ cls: "wx-topic-title-line" });
    titleLine.createSpan({ cls: `wx-row-title${done ? " is-done" : ""}`, text: topic.title });

    const metaLine = main.createDiv({ cls: "wx-topic-meta-line" });
    const date = new Date(topic.createdAt);
    metaLine.createSpan({ text: `${date.getMonth() + 1}/${date.getDate()}` });
    if (done) {
      metaLine.createSpan({ cls: "wx-badge is-ok", text: "已发布" });
    } else if (hasArticle) {
      metaLine.createSpan({ cls: "wx-badge is-ok", text: "在写" });
      metaLine.createSpan({ cls: "wx-topic-note-ref", text: (articleFile as TFile).basename });
    } else if (topic.sourceNotePath) {
      const src = this.plugin.app.vault.getAbstractFileByPath(topic.sourceNotePath);
      if (src instanceof TFile) metaLine.createSpan({ cls: "wx-topic-note-ref", text: `源自 ${src.basename}` });
    }

    const actions = row.createDiv({ cls: "wx-topic-actions" });
    const primary = actions.createEl("button", {
      cls: `wx-btn is-small${hasArticle ? "" : " is-primary"}`,
      text: hasArticle ? "打开" : "开写",
      attr: { type: "button", title: hasArticle ? `打开文章：${topic.articleNotePath}` : "按此选题创建新笔记并打开视觉预览" },
    });
    primary.onclick = () => void (hasArticle ? this.openNote(topic.articleNotePath!, "preview") : this.startTopic(topic.id));

    const more = actions.createEl("button", {
      cls: "wx-icon-btn is-small",
      attr: { type: "button", "aria-label": `更多操作：${topic.title}`, title: "更多操作" },
    });
    setIcon(more, "more-horizontal");
    more.onclick = event => {
      event.stopPropagation();
      const menu = new Menu();
      menu.addItem(item => item.setTitle("改标题").setIcon("pencil").onClick(() => {
        this.editingTopicId = topic.id;
        this.host.rerender();
      }));
      const activePath = this.host.notePath();
      if (activePath && activePath !== topic.articleNotePath) {
        menu.addItem(item => item.setTitle("关联到当前打开的笔记").setIcon("link").onClick(() => {
          void this.plugin.associateTopicArticle(topic.id, activePath)
            .then(() => { new Notice("已关联到当前笔记"); this.host.rerender(); })
            .catch(error => new Notice(errorMessage(error)));
        }));
      }
      if (topic.sourceNotePath && this.plugin.app.vault.getAbstractFileByPath(topic.sourceNotePath) instanceof TFile) {
        menu.addItem(item => item.setTitle("打开来源笔记").setIcon("file-text").onClick(() => {
          void this.plugin.openTopicSource(topic.id).catch(error => new Notice(errorMessage(error)));
        }));
      }
      menu.addSeparator();
      menu.addItem(item => item.setTitle("删除选题").setIcon("trash-2").onClick(() => {
        void this.plugin.deleteTopic(topic.id)
          .then(() => { new Notice("已从选题库删除"); this.host.rerender(); })
          .catch(error => new Notice(errorMessage(error)));
      }));
      menu.showAtMouseEvent(event);
    };
  }

  // ---------------- 统计（热力图 + 里程碑 + 本周打卡） ----------------

  private renderStats(container: HTMLElement): void {
    const root = container.createDiv({ cls: "wx-pane wx-stats-pane" });
    const goal = this.plugin.data.weeklyGoal ?? 2;
    const published = this.plugin.data.publishedArticles ?? {};
    const now = Date.now();
    const week = deliveryWeek(publishedLog(published), now);

    // 1. 当前笔记实时状态 + 一键标记已发布
    const currentPath = this.host.notePath();
    if (currentPath) {
      const markdown = this.markdown(currentPath);
      const visibleChars = countArticleChars(markdown);
      const readMinutes = Math.max(1, Math.ceil(visibleChars / 400));
      const publishedAt = this.plugin.isPublished(currentPath);
      const currentCard = root.createDiv({ cls: "wx-card wx-current-stat" });
      const head = currentCard.createDiv({ cls: "wx-current-stat-head" });
      head.createEl("strong", { text: this.title(currentPath) || "当前笔记" });
      head.createSpan({ cls: `wx-badge${publishedAt ? " is-ok" : ""}`, text: publishedAt ? "已发布" : "未标记发布" });
      const metrics = currentCard.createDiv({ cls: "wx-current-stat-metrics" });
      metrics.createSpan({ text: `净字数 ${visibleChars.toLocaleString()} 字` });
      metrics.createSpan({ text: `· 预计阅读 ${readMinutes} 分钟` });
      const act = currentCard.createDiv({ cls: "wx-current-stat-act" });
      if (publishedAt) {
        act.createSpan({ cls: "wx-faint", text: `发布于 ${new Date(publishedAt).toLocaleDateString()}` });
        const undo = act.createEl("button", { cls: "wx-link", text: "撤销发布标记", attr: { type: "button" } });
        undo.onclick = () => void this.plugin.setPublished(currentPath, false).then(() => this.host.rerender());
      } else {
        const mark = act.createEl("button", { cls: "wx-btn is-small is-primary", text: "✓ 标记这篇已发布", attr: { type: "button" } });
        mark.onclick = () => void this.plugin.setPublished(currentPath, true).then(() => this.host.rerender());
      }
    }

    // 2. 成长阶段与核心累计卡片
    this.renderGrowth(root, goal);

    // 3. 本周进度与目标调节
    const today = (new Date().getDay() + 6) % 7;
    const bars = root.createDiv({ cls: "wx-week" });
    DAY_LABELS.forEach((label, index) => {
      const day = bars.createDiv({ cls: `wx-day${week.days[index] ? " is-done" : ""}${index === today ? " is-today" : ""}` });
      day.createSpan({ cls: "wx-day-bar" });
      day.createSpan({ text: label });
    });
    const line = root.createDiv({ cls: "wx-week-text" });
    if (this.editGoal) {
      line.createSpan({ text: "每周目标" });
      const stepper = line.createSpan({ cls: "wx-stepper" });
      const minus = stepper.createEl("button", { text: "−", attr: { type: "button", "aria-label": "减少每周目标" } });
      stepper.createSpan({ text: String(goal) });
      const plus = stepper.createEl("button", { text: "+", attr: { type: "button", "aria-label": "增加每周目标" } });
      const set = (value: number): void => { this.plugin.data.weeklyGoal = Math.max(1, Math.min(7, value)); void this.plugin.persist(); this.host.rerender(); };
      minus.onclick = () => set(goal - 1);
      plus.onclick = () => set(goal + 1);
      line.createSpan({ text: "篇" });
      const done = line.createEl("button", { cls: "wx-link", text: "好", attr: { type: "button" } });
      done.onclick = () => { this.editGoal = false; this.host.rerender(); };
    } else {
      line.createSpan({ text: "本周已发 " });
      line.createEl("b", { text: String(week.count) });
      line.createSpan({ text: " 篇 · 目标 " });
      const edit = line.createEl("button", { cls: "wx-goal", text: `${goal} 篇 ✎`, attr: { type: "button", title: "点击修改每周目标" } });
      edit.onclick = () => { this.editGoal = true; this.host.rerender(); };
      line.createSpan({ text: week.count >= goal ? " · 已达标" : ` · 还差 ${goal - week.count} 篇` });
    }
    this.info(line, "只统计真正发表的文章：点上方「标记这篇已发布」，或把笔记归进「已发布」文件夹会自动计入。");

    // 4. 写作产出热力图（近 20 周 GitHub 绿格子）
    const heatmap = buildHeatmapGrid(published, 20, now);
    this.heading(
      root,
      "写作产出热力图",
      "按日展示近 20 周已发布文章的产出密度，颜色越深代表当日发表字数越多。点击有产出的格子可查看当天文章。",
      `活跃 ${heatmap.activeDays} 天`,
    );
    const heatCard = root.createDiv({ cls: "wx-card wx-heatmap-card" });
    const monthsRow = heatCard.createDiv({ cls: "wx-heatmap-months" });
    for (const item of heatmap.monthLabels) {
      const tag = monthsRow.createSpan({ text: item.label });
      tag.style.gridColumnStart = String(item.weekIndex + 1);
    }
    const gridWrap = heatCard.createDiv({ cls: "wx-heatmap-wrap" });
    const dayAxis = gridWrap.createDiv({ cls: "wx-heatmap-axis" });
    for (const label of ["一", "", "三", "", "五", "", "日"]) {
      dayAxis.createSpan({ text: label });
    }
    const grid = gridWrap.createDiv({ cls: "wx-heatmap-grid", attr: { role: "grid", "aria-label": "写作产出热力图" } });
    let selectedCell = null as (typeof heatmap.weeks)[number][number] | null;
    for (const weekCells of heatmap.weeks) {
      const col = grid.createDiv({ cls: "wx-heatmap-col" });
      for (const cell of weekCells) {
        if (cell.dateKey === this.selectedHeatmapDay) selectedCell = cell;
        const box = col.createEl("button", {
          cls: `wx-heatmap-cell is-lv-${cell.level}${cell.isToday ? " is-today" : ""}${cell.isFuture ? " is-future" : ""}${cell.dateKey === this.selectedHeatmapDay ? " is-selected" : ""}`,
          attr: {
            type: "button",
            "aria-label": cell.articles
              ? `${cell.dateKey}：${cell.articles} 篇 · ${cell.chars.toLocaleString()} 字`
              : `${cell.dateKey}：无发布记录`,
          },
        });
        const tip = cell.articles
          ? `${cell.dateKey}\n${cell.articles} 篇 · ${cell.chars.toLocaleString()} 字\n${cell.titles.join("、")}`
          : `${cell.dateKey} · 无发布`;
        setTooltip(box, tip, { placement: "top" });
        if (!cell.isFuture) {
          box.onclick = () => {
            this.selectedHeatmapDay = this.selectedHeatmapDay === cell.dateKey ? "" : cell.dateKey;
            this.host.rerender();
          };
        }
      }
    }
    const legend = heatCard.createDiv({ cls: "wx-heatmap-legend" });
    legend.createSpan({ text: "少" });
    for (const lv of [0, 1, 2, 3, 4] as const) {
      legend.createSpan({ cls: `wx-heatmap-cell is-lv-${lv}` });
    }
    legend.createSpan({ text: "多" });

    if (selectedCell && selectedCell.articles > 0) {
      const detail = heatCard.createDiv({ cls: "wx-heatmap-detail" });
      detail.createEl("strong", { text: `${selectedCell.dateKey} · 共 ${selectedCell.articles} 篇（${selectedCell.chars.toLocaleString()} 字）` });
      for (const title of selectedCell.titles) {
        detail.createDiv({ cls: "wx-faint", text: `· ${title}` });
      }
    }

    // 5. 最近已发布文章列表
    const recentPublished = Object.entries(published)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, 10);
    this.heading(root, "最近发布", "按发表日期倒序排列，点开直接查看。", `${Object.keys(published).length} 篇`);
    const pubList = root.createDiv({ cls: "wx-card wx-list" });
    if (!recentPublished.length) {
      pubList.createDiv({ cls: "wx-faint wx-pad", text: "还没有已发布记录。归入「已发布」文件夹或点上方「标记这篇已发布」即可计入。" });
    }
    for (const [notePath, info] of recentPublished) {
      const row = pubList.createDiv({ cls: "wx-row is-click" });
      row.createSpan({ cls: "wx-row-title", text: this.title(notePath) });
      row.createSpan({ cls: "wx-faint", text: `${formatChars(info.chars)} · ${new Date(info.at).toLocaleDateString()}` });
      row.onclick = () => void this.openNote(notePath, "preview");
    }
  }

  // 成长卡片：累计字数长出阶段，篇数，连续达标周数。
  private renderGrowth(root: HTMLElement, goal: number): void {
    const growth = growthSummary(this.plugin.data.publishedArticles ?? {}, goal, Date.now());
    const card = root.createDiv({ cls: "wx-growth" });
    const head = card.createDiv({ cls: "wx-growth-head" });
    const icon = head.createSpan({ cls: "wx-growth-icon" });
    setIcon(icon, "sprout");
    head.createSpan({ cls: "wx-growth-stage", text: growth.stage.name });
    this.info(head, `累计字数长出阶段：${GROWTH_STAGES.map(stage => `${stage.name} ${stage.chars ? formatChars(stage.chars) : "起步"}`).join(" → ")}。只统计真正发表的文章，按读者能看到的字数算。`);
    head.createSpan({ cls: "wx-grow" });
    head.createSpan({ cls: "wx-growth-total", text: `${formatChars(growth.chars)} · ${growth.articles} 篇` });
    const bar = card.createDiv({ cls: "wx-growth-bar" });
    bar.createSpan().style.width = `${Math.round(growth.stage.progress * 100)}%`;
    const foot = card.createDiv({ cls: "wx-growth-foot" });
    foot.createSpan({ text: growth.stage.next ? `再写 ${formatChars(growth.stage.remaining)}，长到「${growth.stage.next}」` : "已经成林" });
    foot.createSpan({ text: growth.streak.current ? `连续达标 ${growth.streak.current} 周 · 最佳 ${growth.streak.best} 周` : growth.streak.best ? `最佳连续 ${growth.streak.best} 周` : "达成每周目标就开始累计" });
  }

  private async openNote(path: string, tab: WorkbenchTab): Promise<void> {
    const file = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) { new Notice("这篇笔记已移动或删除。"); return; }
    const open = this.plugin.findMarkdownView(path);
    if (open) this.plugin.app.workspace.revealLeaf(open.leaf);
    else await this.plugin.app.workspace.getLeaf(false).openFile(file);
    this.host.switchTab(tab);
  }

  private async startTopic(topicId: string): Promise<void> {
    try {
      const file = await this.plugin.createTopicArticle(topicId);
      await this.openNote(file.path, "preview");
    } catch (error) { new Notice(errorMessage(error)); }
  }

  // ---------------- 封面与手填摘要 ----------------

  private activeKit(): StyleKitRecord | undefined {
    const kits = this.plugin.data.styleKits ?? [];
    return kits.find(kit => kit.id === this.plugin.data.activeStyleKit);
  }

  private renderKitPicker(container: HTMLElement): void {
    const kits = this.plugin.data.styleKits ?? [];
    const select = container.createEl("select", { cls: "wx-kit-select", attr: { "aria-label": "风格包" } });
    select.createEl("option", { value: "", text: "不用风格包" });
    for (const kit of kits) select.createEl("option", { value: kit.id, text: `风格包：${kit.name}` });
    select.createEl("option", { value: "__manage", text: kits.length ? "管理风格包…" : "新建风格包…" });
    select.value = this.activeKit()?.id ?? "";
    select.onchange = () => {
      if (select.value === "__manage") { new StyleKitModal(this.plugin, this.activeKit(), () => this.host.rerender()).open(); select.value = this.activeKit()?.id ?? ""; return; }
      this.plugin.data.activeStyleKit = select.value || undefined;
      void this.plugin.persist().then(() => this.host.rerender());
    };
  }

  private renderCover(container: HTMLElement, path: string): void {
    const root = container.createDiv({ cls: "wx-pane" });
    const article = this.plugin.getArticle(path);
    const frontmatter = this.plugin.noteFrontmatter(path);
    const field = (label: string, hint = ""): HTMLElement => {
      const box = root.createDiv({ cls: "wx-field" });
      const head = box.createDiv({ cls: "wx-label" });
      head.createSpan({ text: label });
      if (hint) this.info(head, hint);
      return box;
    };
    const titleBox = field("主标题", "传到公众号时作为草稿标题，上传前还能再改");
    const currentTitle = article.title || this.title(path);
    const titleInput = titleBox.createEl("input", { cls: "wx-input is-title", attr: { type: "text", maxlength: "64", "aria-label": "主标题" } });
    titleInput.value = currentTitle;
    titleInput.onchange = () => void this.plugin.saveArticle(path, current => { current.title = titleInput.value.trim(); })
      .catch(error => new Notice(errorMessage(error)));

    const digestBox = field("分享摘要", "保存到笔记属性 digest，限 120 字。");
    const digest = digestBox.createEl("textarea", { cls: "wx-input wx-subtitle", attr: { maxlength: "120", rows: "3", "aria-label": "分享摘要" } });
    digest.value = typeof frontmatter.digest === "string" ? frontmatter.digest : "";
    const count = digestBox.createDiv({ cls: "wx-count" });
    const updateCount = (): void => { count.setText(`${[...digest.value].length} / 120`); };
    updateCount();
    digest.oninput = updateCount;
    digest.onchange = () => void this.plugin.setNoteFrontmatter(path, { digest: digest.value.trim() || undefined }).catch(error => new Notice(errorMessage(error)));

    const coverBox = field("封面图", "选取库中图片会将路径写入笔记属性 write-wechat-cover。叠加标题时，WriteX 会保存新图，保留原图。");
    const coverPath = typeof frontmatter["write-wechat-cover"] === "string" ? frontmatter["write-wechat-cover"] : "";
    const coverFile = coverPath ? this.plugin.app.metadataCache.getFirstLinkpathDest(coverPath, path) ?? this.plugin.app.vault.getAbstractFileByPath(coverPath) : null;
    const previews = coverBox.createDiv({ cls: "wx-covers" });
    const main = previews.createDiv({ cls: "wx-cover-main" });
    const square = previews.createDiv({ cls: "wx-cover-square" });
    if (coverFile instanceof TFile) {
      const src = this.plugin.app.vault.getResourcePath(coverFile);
      main.createEl("img", { attr: { src, alt: "头条封面 2.35:1" } });
      square.createEl("img", { attr: { src, alt: "转发小图 1:1" } });
    } else {
      main.createDiv({ cls: "wx-faint", text: "还没有封面图" });
    }
    const caption = coverBox.createDiv({ cls: "wx-cover-cap" });
    caption.createSpan({ text: "头条封面 2.35:1" });
    caption.createSpan({ text: "转发小图 1:1" });
    if (this.renderBusy(coverBox)) return;
    this.button(coverBox, "从库中选择封面", () => {
      new VaultImageSuggestModal(this.plugin, file => void this.chooseLocalCover(path, file)).open();
    }, "is-wide is-primary");
    if (coverFile instanceof TFile) {
      const chips = coverBox.createDiv({ cls: "wx-chips" });
      const overlay = chips.createEl("button", { cls: `wx-chip${article.coverOverlay ? " is-on" : ""}`, text: article.coverOverlay ? "移除标题" : "叠加标题", attr: { type: "button", title: "在本地合成 900 × 383 封面，保留原图" } });
      overlay.onclick = () => void this.toggleOverlay(path, coverFile.path);
      if (article.coverOverlay) coverBox.createDiv({ cls: "wx-faint", text: "转发小图居中裁切，标题可能被截断。" });
    }
    const generator = coverBox.createEl("details", { cls: "wx-rule" });
    generator.createEl("summary", { text: "生成新封面（可选）" });
    generator.open = this.showCoverGenerator;
    generator.ontoggle = () => { this.showCoverGenerator = generator.open; };
    const kitRow = generator.createDiv({ cls: "wx-route" });
    kitRow.createSpan({ text: "风格" });
    this.renderKitPicker(kitRow);
    this.info(kitRow, "选了风格包：封面用它的画风提示词，Codex 路线还会附上参考图；没选就用下面的构图风格。");
    const styles = generator.createDiv({ cls: "wx-chips" });
    if (!this.activeKit()) for (const style of Object.keys(COVER_STYLES) as CoverStyle[]) {
      const chip = styles.createEl("button", { cls: `wx-chip${style === this.coverStyle ? " is-on" : ""}`, text: style, attr: { type: "button" } });
      chip.onclick = () => { this.coverStyle = style; this.host.rerender(); };
    }
    const routeRow = generator.createDiv({ cls: "wx-route" });
    routeRow.createSpan({ text: "生图路线" });
    const select = routeRow.createEl("select", { attr: { "aria-label": "生图路线" } });
    const codexOk = this.plugin.agentImageCapability !== "unavailable";
    const openaiOk = this.plugin.agentSettings.hasImageApiKey;
    select.createEl("option", { value: "codex", text: `Codex · ChatGPT 账号${codexOk ? "" : "（本次会话检测到不可用）"}` });
    select.createEl("option", { value: "openai", text: `OpenAI 图片 API · 按量计费${openaiOk ? "" : "（未设置 Key）"}` });
    select.value = this.coverRoute;
    select.onchange = () => { this.coverRoute = select.value === "openai" ? "openai" : "codex"; this.host.rerender(); };
    const routeOk = this.coverRoute === "codex" ? codexOk : openaiOk;
    const routeName = this.coverRoute === "codex" ? "Codex" : "OpenAI 图片 API · 按量计费";
    const action = coverFile ? "更换封面" : "生成封面";
    this.button(generator, routeOk ? `${action} · ${routeName}` : (this.coverRoute === "codex" ? "Codex 生图不可用" : "请在设置中填写 OpenAI 图片 API Key"), () => void this.generateCover(path), "is-wide", !routeOk);
    this.info(routeRow, "生图使用选中的服务，发送主标题、摘要和风格提示词。Codex 路线可附加风格参考图。");
    if (this.coverCalm) {
      const calm = coverBox.createDiv({ cls: `wx-calm${this.coverCalm.calm ? "" : " is-warn"}` });
      calm.createEl("b", { text: this.coverCalm.calm ? "✓ 不吵" : "有点吵" });
      calm.createSpan({ text: ` 主色 ${this.coverCalm.colors} 种 · 边缘密度 ${(this.coverCalm.edgeDensity * 100).toFixed(0)}%${this.coverCalm.calm ? "" : " · 建议换一张"}` });
    }
    const rule = generator.createEl("details", { cls: "wx-rule" });
    rule.createEl("summary", { text: "封面生成约束（防“吵”）" });
    rule.createDiv({ text: "极简、单一主体、主体居中（裁成 2.35:1 和 1:1 都不会被切掉）、大面积留白、最多两种颜色且主色取自当前排版色板、不出现文字/Logo/水印/边框。生成后在本地检查主色数量和画面复杂度。" });

    // 成长只认真正发表：在微信后台发表后点这里，才计一篇、计字数。
    const publishedAt = this.plugin.isPublished(path);
    const published = root.createDiv({ cls: `wx-published${publishedAt ? " is-done" : ""}` });
    if (publishedAt) {
      published.createSpan({ text: `✓ 已发布 · ${new Date(publishedAt).toLocaleDateString()}` });
      const undo = published.createEl("button", { cls: "wx-link", text: "撤销", attr: { type: "button" } });
      undo.onclick = () => void this.plugin.setPublished(path, false).then(() => this.host.rerender());
    } else {
      this.button(published, "在微信发表了？标记已发布", () => void this.plugin.setPublished(path, true).then(() => this.host.rerender()), "is-wide");
      this.info(published, "成长和每周目标按已发布记录计算。");
    }
  }

  private async chooseLocalCover(path: string, file: TFile): Promise<void> {
    if (this.host.notePath() !== path) return;
    await this.run("设置封面中…", async () => {
      await this.plugin.setNoteFrontmatter(path, { "write-wechat-cover": file.path });
      await this.plugin.saveArticle(path, current => {
        current.coverSource = file.path;
        current.coverOverlay = false;
      });
      this.coverCalm = null;
    });
  }

  private async generateCover(path: string): Promise<void> {
    await this.run(this.coverRoute === "codex" ? "Codex 生成封面中…" : "OpenAI 图片 API 生成封面中…", async signal => {
      const article = this.plugin.getArticle(path);
      const frontmatter = this.plugin.noteFrontmatter(path);
      const kit = this.activeKit();
      const base = coverPrompt({ title: article.title || this.title(path), subtitle: typeof frontmatter.digest === "string" ? frontmatter.digest : "", style: this.coverStyle, accent: this.host.themeAccent() });
      const prompt = kit ? `${base}\n风格（以此为准）：${kit.prompt}${kit.refs.length && this.coverRoute === "codex" ? "\n已附上参考图：只学习画风、配色和留白，不照搬内容。" : ""}` : base;
      const asset = this.coverRoute === "codex"
        ? await this.plugin.generateImageWithAgent(path, prompt, undefined, signal, "1536x1024", kit?.refs ?? [])
        : await this.plugin.generateImageWithOpenAI(path, prompt, undefined, "1536x1024");
      if (signal.aborted) return;
      const { bytes, calm } = await this.cropCover(asset.filePath, article.coverOverlay ? article.title || this.title(path) : "");
      if (signal.aborted) return;
      const coverPath = await this.plugin.writeCoverCrop(asset.filePath, bytes);
      await this.plugin.setNoteFrontmatter(path, { "write-wechat-cover": coverPath });
      await this.plugin.saveArticle(path, current => { current.coverSource = asset.filePath; });
      this.coverCalm = calm;
    });
  }

  private async toggleOverlay(path: string, currentCover: string): Promise<void> {
    const article = this.plugin.getArticle(path);
    const overlay = !article.coverOverlay;
    const source = overlay ? currentCover : article.coverSource;
    await this.run("本地合成封面中…", async signal => {
      if (!source || !(this.plugin.app.vault.getAbstractFileByPath(source) instanceof TFile)) {
        throw new Error("找不到封面原图，请从库中选择图片。");
      }
      let coverPath = source;
      if (overlay) {
        const { bytes } = await this.cropCover(source, article.title || this.title(path));
        if (signal.aborted) return;
        coverPath = await this.plugin.writeCoverCrop(source, bytes);
      }
      if (signal.aborted) return;
      await this.plugin.setNoteFrontmatter(path, { "write-wechat-cover": coverPath });
      await this.plugin.saveArticle(path, current => {
        current.coverSource = source;
        current.coverOverlay = overlay;
      });
    });
  }

  private async cropCover(sourcePath: string, overlayTitle = ""): Promise<{ bytes: ArrayBuffer; calm: { calm: boolean; colors: number; edgeDensity: number } }> {
    const file = this.plugin.app.vault.getAbstractFileByPath(sourcePath);
    if (!(file instanceof TFile)) throw new Error("找不到封面原图。");
    if (file.stat.size > 100 * 1024 * 1024) throw new Error("封面图片超过 100 MB。");
    const bytes = await this.plugin.app.vault.readBinary(file);
    const image = inspectImage(bytes, { fileName: file.name });
    if (!image.complete || image.animated) throw new Error("合成封面需要完整的静态图片。");
    if (image.width && image.height && image.width * image.height > 40_000_000) throw new Error("请选用 4000 万像素以内的封面图片。");
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const rect = coverCropRect(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = 900;
    canvas.height = 383;
    const context = canvas.getContext("2d");
    if (!context) { bitmap.close(); throw new Error("无法裁切封面。"); }
    try { context.drawImage(bitmap, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, 900, 383); }
    finally { bitmap.close(); }
    const small = document.createElement("canvas");
    small.width = 90;
    small.height = 38;
    const smallContext = small.getContext("2d")!;
    smallContext.drawImage(canvas, 0, 0, 90, 38);
    const calm = assessCoverCalm(smallContext.getImageData(0, 0, 90, 38).data, 90, 38);
    if (overlayTitle.trim()) {
      // 左侧淡入白底保证可读，标题不超过三行；主体在中间，不会被字压住。
      const gradient = context.createLinearGradient(0, 0, 540, 0);
      gradient.addColorStop(0, "rgba(255,255,255,0.9)");
      gradient.addColorStop(0.7, "rgba(255,255,255,0.55)");
      gradient.addColorStop(1, "rgba(255,255,255,0)");
      context.fillStyle = gradient;
      context.fillRect(0, 0, 540, 383);
      const lines = wrapCoverTitle(overlayTitle, 9);
      context.fillStyle = "#1f2421";
      context.font = '700 40px "Songti SC", "Noto Serif SC", "Source Han Serif SC", serif';
      context.textBaseline = "middle";
      const lineHeight = 54;
      const top = 383 / 2 - (lines.length - 1) * lineHeight / 2;
      lines.forEach((line, index) => context.fillText(line, 52, top + index * lineHeight));
    }
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("无法导出封面。")), "image/png"));
    return { bytes: await blob.arrayBuffer(), calm };
  }
}
