import {
  App,
  FileSystemAdapter,
  MarkdownView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  normalizePath,
  requestUrl,
  type Editor,
} from "obsidian";
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { CodexImageUnavailableError, CodexRuntime } from "./codex";
import { AGENT_LABELS, ChatAgentRuntime, configuredAgentModel, setConfiguredAgentModel } from "./chatAgents";
import { setTopicDecision } from "./topicStrategy";
import { SerializedTopicMutationQueue } from "./topicMutation";
import { inspectImage } from "./images";
import { createCloudClient, createRelayClient, openWeChatSync as showWeChatSync, verifyRelayConnection } from "./sync";
import { normalizeRelayUrl, type WriteRelayClient } from "./writeRelay";
import { canReuseRelayAccountBinding, wechatImageCacheKey } from "./wechatImageCache";
import { VaultSkillIndex, type LocalSkill } from "./skills";
import { CURRENT_PLUGIN_ID, isLegacyPluginEnabled, readInitialPluginData } from "./pluginMigration";
import { THEME_CATALOG } from "./themeCatalog";
import { ThemeInstaller } from "./themeInstaller";
import { ThemeService } from "./themeService";
import { ThemeStore } from "./themeStore";
import { buildThemeCompilePrompt, type ThemeCompileSource } from "./themeCompiler";
import { AgentView, VIEW_TYPE, WRITEX_ICON } from "./view";
import { TopicLibraryView, TOPIC_LIBRARY_VIEW_TYPE } from "./topicLibraryView";
import { topicArticleFileName } from "./topicLibraryController";
import { CreatedTopicArticleUnlinkedError, createOrAssociateTopicArticle } from "./topicArticleCreation";
import { extractMarkdownImageSources } from "./wechat";
import { needsUpgradeConsent, upgradeBackupName } from "./upgradeGate";
import { UpgradeModal } from "./upgradeModal";
import { backfillPublished, countArticleChars, growthMilestones, growthSummary } from "./growth";
import {
  deleteTopicRecord,
  createManualTopic,
  moveTopicSourcePaths,
  renameTopicRecord,
  setTopicArticlePath,
} from "./topics";
import {
  DEFAULT_SETTINGS,
  ensureOriginalAssetPairs,
  emptyNoteState,
  mergeReferencedImageAssets,
  migratePersistedData,
  moveNoteStatePath,
  type AgentSettings,
  type ArticleState,
  type ChatAgentId,
  type ImageAsset,
  type ImageCapability,
  type ImageProvider,
  type ImageSize,
  type NoteState,
  type PersistedData,
  type RelayAccountBinding,
  type TopicIdea,
  type WeChatImageCacheEntry,
} from "./types";

// Compatibility keys are vault-global SecretStorage IDs. Do not rename them with the public plugin ID.
const IMAGE_KEY_ID = "obsidian-agent-openai-image-key";
const RELAY_KEY_ID = "write-wechat-relay-key";
const CLOUD_TOKEN_ID = "writex-cloud-access-token";
const CLOUD_INSTALLATION_TOKEN_ID = "writex-cloud-installation-token";
const MAX_IMAGE_BYTES = 100 * 1024 * 1024;

interface StoreImageMetadata {
  source: ImageAsset["source"];
  prompt?: string;
  provider?: ImageProvider;
  model?: string;
  messageId?: string;
  writeCredits?: number;
  relatedOriginalPath?: string;
  optimizationSummary?: string;
}

interface ObsidianAppWithSettings extends App {
  setting?: {
    open(): void;
    openTabById(id: string): void;
  };
}

export default class ObsidianAgentPlugin extends Plugin {
  data: PersistedData = { version: 6, settings: { ...DEFAULT_SETTINGS }, notes: {}, topics: [] };
  runtime = new CodexRuntime(() => this.data.settings.codexPath);
  chatRuntime = new ChatAgentRuntime(this.runtime, () => this.data.settings);
  themeService!: ThemeService;
  private imageCapability: ImageCapability = "unknown";
  private persistChain: Promise<void> = Promise.resolve();
  private referencedImageSyncChain: Promise<void> = Promise.resolve();
  private readonly topicArticleCreatePending = new Set<string>();
  private readonly topicArticleUnlinkedPaths = new Map<string, string>();
  private readonly topicMutationQueue = new SerializedTopicMutationQueue();
  private skillIndex!: VaultSkillIndex;
  // ponytail: session verification preserves zero-request repeat copies; recheck after changing the Relay's account in place.
  private verifiedRelayUrls = new Set<string>();

  override async onload(): Promise<void> {
    await this.requireSafePluginIdMigration();
    // 旧版数据需要用户确认与备份，完成后进入新版。
    if (needsUpgradeConsent(await this.loadData())) {
      this.waitForUpgradeConsent();
      return;
    }
    await this.startPlugin();
  }

  private upgradeOffered = false;
  private upgradeRibbon: HTMLElement | null = null;

  private waitForUpgradeConsent(): void {
    const open = (): void => new UpgradeModal(this.app, this.manifest.version, () => this.acceptUpgrade(), () => {
      if (!this.upgradeOffered) new Notice("WriteX 新版暂未启用，你的数据没有被改动。需要时运行「WriteX：启用新版」。", 8000);
      this.upgradeOffered = true;
    }).open();
    this.addCommand({ id: "accept-upgrade", name: "启用新版", callback: open });
    this.upgradeRibbon = this.addRibbonIcon("sparkles", "WriteX：启用新版", open);
    this.app.workspace.onLayoutReady(open);
  }

  // 先把 data.json 原样备份到插件文件夹；备份失败就不启用，保证旧数据完好。
  private async acceptUpgrade(): Promise<void> {
    const adapter = this.app.vault.adapter;
    const folder = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    const source = `${folder}/data.json`;
    const backup = `${folder}/${upgradeBackupName(this.manifest.version, new Date())}`;
    const text = await adapter.read(source);
    await adapter.write(backup, text);
    if (await adapter.read(backup) !== text) throw new Error("备份校验失败");
    await this.startPlugin();
    await this.persist();
    this.upgradeRibbon?.remove();
    this.removeCommand("accept-upgrade");
    new Notice(`WriteX ${this.manifest.version} 已启用；升级前的数据备份在 ${backup}`, 10_000);
    void this.activateView();
  }

  private async startPlugin(): Promise<void> {
    await this.loadState();
    this.skillIndex = new VaultSkillIndex(this.getVaultBasePath());
    const themeStore = new ThemeStore(this.getVaultBasePath());
    const themeInstaller = new ThemeInstaller(themeStore, THEME_CATALOG, async ({ url, signal }) => {
      if (signal.aborted) throw new DOMException("cancelled", "AbortError");
      const response = await requestUrl({ url, method: "GET", throw: false });
      if (signal.aborted) throw new DOMException("cancelled", "AbortError");
      if (response.status < 200 || response.status >= 300) throw new Error(`下载排版失败：HTTP ${response.status}`);
      return new Uint8Array(response.arrayBuffer);
    });
    this.themeService = new ThemeService({
      store: themeStore,
      installer: themeInstaller,
      catalog: THEME_CATALOG,
      palettePreferences: {
        get: themeId => this.data.themePalettes?.[themeId],
        set: (themeId, paletteId) => {
          const next = { ...(this.data.themePalettes ?? {}) };
          if (paletteId) next[themeId] = paletteId;
          else delete next[themeId];
          this.data.themePalettes = next;
          void this.persist();
        },
      },
    });
    await this.themeService.initialize();
    this.registerView(VIEW_TYPE, leaf => new AgentView(leaf, this));
    this.app.workspace.onLayoutReady(() => void this.backfillGrowth().catch(() => undefined));
    this.registerView(TOPIC_LIBRARY_VIEW_TYPE, leaf => new TopicLibraryView(leaf, this));
    this.addRibbonIcon(WRITEX_ICON, "打开 WriteX", () => void this.activateView());

    this.addCommand({
      id: "open-agent",
      name: "打开排版侧栏",
      callback: () => void this.activateView(),
    });
    this.addCommand({
      id: "open-topic-library",
      name: "打开 WriteX 选题库",
      callback: () => void this.activateTopicLibrary(),
    });
    this.addCommand({
      id: "open-layout-studio",
      name: "打开排版工作室",
      callback: () => void this.activateView().then(view => view?.openStudio()).catch(error => new Notice(errorMessage(error))),
    });
    this.addCommand({
      id: "quote-card",
      name: "把选中段落设为金句卡",
      editorCheckCallback: (checking, editor) => {
        const available = Boolean(editor.getSelection().trim());
        if (available && !checking) this.convertSelectionToQuoteCard(editor);
        return available;
      },
    });
    this.registerEvent(this.app.workspace.on("editor-menu", (menu, editor, info) => {
      if (!info.file) return;
      if (!editor.getSelection().trim()) return;
      menu.addItem(item => item
        .setTitle("WriteX：设为金句卡")
        .setIcon("quote")
        .onClick(() => this.convertSelectionToQuoteCard(editor)));
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (!(file instanceof TFile) || file.extension !== "md") return;
      void this.rebindNotePath(oldPath, file.path).catch(error => console.error("WriteX failed to rebind a renamed note", error));
    }));
    this.addSettingTab(new AgentSettingTab(this.app, this));
  }

  override onunload(): void {
    this.chatRuntime.stop();
  }

  private async requireSafePluginIdMigration(): Promise<void> {
    if (this.manifest.id !== CURRENT_PLUGIN_ID) {
      throw new Error(`WriteX ${this.manifest.version} 必须安装在 ${CURRENT_PLUGIN_ID} 目录，当前 ID 为 ${this.manifest.id}。`);
    }
    if (!await isLegacyPluginEnabled(this.app.vault.adapter, this.app.vault.configDir)) return;
    const message = "检测到旧版 WriteX（obsidian-agent）仍处于启用状态。请先在第三方插件中停用旧版，再启用新版 WriteX；旧数据不会被删除。";
    new Notice(message, 15_000);
    throw new Error(message);
  }

  async activateView(): Promise<AgentView | null> {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    const view = leaf.view instanceof AgentView ? leaf.view : null;
    view?.syncActiveNote();
    return view;
  }

  async activateTopicLibrary(focusedTopicId = "", candidateTargetPath?: string): Promise<TopicLibraryView | null> {
    const source = this.app.workspace.getActiveFile();
    if (!candidateTargetPath && source?.extension === "md") candidateTargetPath = source.path;
    let leaf = this.app.workspace.getLeavesOfType(TOPIC_LIBRARY_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: TOPIC_LIBRARY_VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    const view = leaf.view instanceof TopicLibraryView ? leaf.view : null;
    view?.setActivation({ focusedTopicId, candidateTargetPath });
    return view;
  }

  async associateTopicArticle(topicId: string, articlePath: string): Promise<void> {
    const article = this.app.vault.getAbstractFileByPath(articlePath);
    if (!(article instanceof TFile) || article.extension !== "md") throw new Error("选择的文章已移动或删除，请重新选择。");
    await this.persistTopicMutation(() => setTopicArticlePath(this.data.topics, topicId, article.path));
    this.topicArticleUnlinkedPaths.delete(topicId);
  }

  getTopicArticleTargetPath(topicId: string): string {
    const topic = this.findTopicById(topicId);
    if (!topic) throw new Error("这条选题已经不存在。");
    const pendingPath = this.topicArticleUnlinkedPaths.get(topicId);
    if (pendingPath && this.app.vault.getAbstractFileByPath(pendingPath) instanceof TFile) return pendingPath;
    const source = topic.sourceNotePath && this.app.vault.getAbstractFileByPath(topic.sourceNotePath) instanceof TFile
      ? topic.sourceNotePath
      : this.app.workspace.getActiveFile()?.path ?? "";
    const fileName = topicArticleFileName(topic.title);
    const folder = this.app.fileManager.getNewFileParent(source, fileName);
    const prefix = folder.path ? `${folder.path}/` : "";
    const base = fileName.replace(/\.md$/i, "");
    let path = normalizePath(`${prefix}${fileName}`);
    for (let suffix = 2; this.app.vault.getAbstractFileByPath(path); suffix += 1) path = normalizePath(`${prefix}${base} ${suffix}.md`);
    return path;
  }

  async createTopicArticle(topicId: string, confirmedPath?: string): Promise<TFile> {
    const topic = this.findTopicById(topicId);
    if (!topic) throw new Error("这条选题已经不存在。");
    const linked = topic.articleNotePath ? this.app.vault.getAbstractFileByPath(topic.articleNotePath) : null;
    if (linked instanceof TFile && linked.extension === "md") return linked;
    if (this.topicArticleCreatePending.has(topicId)) throw new Error("这条选题正在创建文章，请勿重复点击。");
    this.topicArticleCreatePending.add(topicId);
    try {
      const path = this.getTopicArticleTargetPath(topicId);
      if (confirmedPath && confirmedPath !== path) throw new Error("目标路径已被占用或新建笔记位置已变化，请重新确认后再创建。");
      const file = await createOrAssociateTopicArticle<TFile>({
        linkedPath: linked instanceof TFile ? linked.path : undefined,
        pendingPath: this.topicArticleUnlinkedPaths.get(topicId),
        fileAtPath: candidate => {
          const value = this.app.vault.getAbstractFileByPath(candidate);
          return value instanceof TFile && value.extension === "md" ? value : null;
        },
        nextPath: () => path,
        create: candidate => this.app.vault.create(candidate, ""),
        pathOf: candidate => candidate.path,
        associate: candidate => this.persistTopicMutation(() => setTopicArticlePath(this.data.topics, topicId, candidate.path)).then(() => undefined),
      });
      this.topicArticleUnlinkedPaths.delete(topicId);
      return file;
    } catch (error) {
      if (error instanceof CreatedTopicArticleUnlinkedError) this.topicArticleUnlinkedPaths.set(topicId, error.filePath);
      throw error;
    } finally { this.topicArticleCreatePending.delete(topicId); }
  }

  openSettings(): void {
    const app = this.app as ObsidianAppWithSettings;
    app.setting?.open();
    app.setting?.openTabById(this.manifest.id);
  }

  openWeChatSync(filePath: string, themeId: string, initialTitle = "", quick = false): void {
    showWeChatSync(this, filePath, themeId, initialTitle, quick);
  }

  get agentSettings(): AgentSettings {
    return this.data.settings;
  }

  get agentImageCapability(): ImageCapability {
    return this.imageCapability;
  }

  resetAgentImageCapability(): void {
    this.imageCapability = "unknown";
  }

  getNoteState(filePath: string): NoteState {
    this.data.notes[filePath] ??= emptyNoteState();
    return this.data.notes[filePath];
  }

  // 选中的几行变成 > [!quote] 金句卡，一次 ⌘Z 可撤回。
  convertSelectionToQuoteCard(editor: Editor): void {
    const from = editor.getCursor("from");
    const to = editor.getCursor("to");
    const lines: string[] = [];
    for (let line = from.line; line <= to.line; line += 1) lines.push(editor.getLine(line));
    const body = lines.map(line => line.replace(/^>\s?/, "").trim()).filter(Boolean);
    if (!body.length) return;
    editor.replaceRange(`> [!quote]\n${body.map(line => `> ${line}`).join("\n")}`, { line: from.line, ch: 0 }, { line: to.line, ch: editor.getLine(to.line).length });
    new Notice("已设为金句卡，⌘Z 可撤回");
  }

  getArticle(notePath: string): ArticleState {
    return this.getNoteState(notePath).article ?? { thesis: "", structure: "情绪弧线", sections: [], materials: [], updatedAt: 0 };
  }

  async saveArticle(notePath: string, mutate: (article: ArticleState) => void): Promise<ArticleState> {
    const state = this.getNoteState(notePath);
    const article = state.article ?? this.getArticle(notePath);
    mutate(article);
    article.updatedAt = Date.now();
    state.article = article;
    await this.persist();
    return article;
  }

  async readNoteMarkdown(notePath: string): Promise<string> {
    const view = this.findMarkdownView(notePath);
    if (view) return view.editor.getValue();
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) throw new Error("这篇笔记已移动或删除。");
    return this.app.vault.cachedRead(file);
  }

  // 一次事务写入，Obsidian 里一次 ⌘Z 就能撤回。
  applyNoteEdits(notePath: string, edits: Array<{ from: number; to: number; text: string }>, expectedMarkdown?: string): void {
    if (!edits.length) return;
    const view = this.findMarkdownView(notePath);
    if (!view) throw new Error("请先在编辑器里打开这篇笔记，再写入正文。");
    const editor = view.editor;
    if (expectedMarkdown !== undefined) {
      if (view.getMode() !== "source") throw new Error("在 Obsidian 的编辑模式中打开这篇笔记，才能写入格式。");
      if (editor.getValue() !== expectedMarkdown) throw new Error("正文有改动。请刷新预览后再写入格式。");
    }
    editor.transaction({ changes: [...edits].sort((a, b) => b.from - a.from).map(edit => ({ from: editor.offsetToPos(edit.from), to: editor.offsetToPos(edit.to), text: edit.text })) });
  }

  revealNoteOffset(notePath: string, offset: number): void {
    const view = this.findMarkdownView(notePath);
    if (!view) return;
    const position = view.editor.offsetToPos(offset);
    view.editor.setCursor(position);
    view.editor.scrollIntoView({ from: position, to: position }, true);
    this.app.workspace.revealLeaf(view.leaf);
  }

  // 已经归进「已发布」文件夹的文章补进成长统计；只读还没记录的笔记，没有新增就不写数据。
  private async backfillGrowth(): Promise<void> {
    const known = this.data.publishedArticles ?? {};
    const notes: Array<{ path: string; ctime: number; markdown: string }> = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (known[file.path] || !file.path.split("/").includes("已发布")) continue;
      notes.push({ path: file.path, ctime: file.stat.ctime, markdown: await this.app.vault.cachedRead(file) });
    }
    if (!notes.length) return;
    const next = backfillPublished(known, notes);
    if (Object.keys(next).length === Object.keys(known).length) return;
    this.data.publishedArticles = next;
    await this.persist();
  }

  isPublished(notePath: string): number | undefined {
    return this.data.publishedArticles?.[notePath]?.at;
  }

  // 作者在微信后台发表后点「已发布」才计一篇、计字数；再点一次撤销。
  async setPublished(notePath: string, published: boolean): Promise<void> {
    const now = Date.now();
    const goal = this.data.weeklyGoal ?? 2;
    const before = growthSummary(this.data.publishedArticles ?? {}, goal, now);
    const next = { ...(this.data.publishedArticles ?? {}) };
    if (published) next[notePath] = { chars: countArticleChars(await this.readNoteMarkdown(notePath).catch(() => "")), at: now };
    else delete next[notePath];
    this.data.publishedArticles = next;
    await this.persist();
    if (published) for (const message of growthMilestones(before, growthSummary(next, goal, now))) new Notice(`🌱 ${message}`, 6000);
  }

  async setNoteFrontmatter(notePath: string, values: Record<string, string | undefined>): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) throw new Error("这篇笔记已移动或删除。");
    await this.app.fileManager.processFrontMatter(file, frontmatter => {
      for (const [key, value] of Object.entries(values)) {
        if (value) frontmatter[key] = value;
        else delete frontmatter[key];
      }
    });
  }

  noteFrontmatter(notePath: string): Record<string, unknown> {
    const file = this.app.vault.getAbstractFileByPath(notePath);
    return file instanceof TFile ? this.app.metadataCache.getFileCache(file)?.frontmatter ?? {} : {};
  }

  async writeCoverCrop(sourcePath: string, bytes: ArrayBuffer): Promise<string> {
    const name = basename(sourcePath).replace(/\.[^./]+$/, "") + "-cover-900x383.png";
    const target = await this.app.fileManager.getAvailablePathForAttachment(name, sourcePath);
    await this.app.vault.createBinary(target, bytes);
    return target;
  }

  async persist(): Promise<void> {
    const write = this.persistChain.then(() => this.saveData(this.data));
    this.persistChain = write.catch(() => undefined);
    await write;
  }

  async rebindNotePath(oldPath: string, newPath: string): Promise<boolean> {
    const published = this.data.publishedArticles?.[oldPath];
    if (published && this.data.publishedArticles && !this.data.publishedArticles[newPath]) {
      this.data.publishedArticles[newPath] = published;
      delete this.data.publishedArticles[oldPath];
    }
    const movedState = moveNoteStatePath(this.data.notes, oldPath, newPath);
    const movedTopics = moveTopicSourcePaths(this.data.topics, oldPath, newPath);
    if (!movedState && !movedTopics) return false;
    try {
      await this.persist();
      return true;
    } catch (error) {
      if (movedState) moveNoteStatePath(this.data.notes, newPath, oldPath);
      if (movedTopics) moveTopicSourcePaths(this.data.topics, newPath, oldPath);
      throw error;
    }
  }

  findTopicById(topicId: string): TopicIdea | undefined {
    return this.data.topics.find(topic => topic.id === topicId);
  }

  private persistTopicMutation<T>(mutate: () => T | Promise<T>): Promise<T> {
    return this.topicMutationQueue.run({
      snapshot: () => ({ topics: structuredClone(this.data.topics), profile: structuredClone(this.data.topicPositioningProfile) }),
      mutate,
      persist: () => this.persist(),
      restore: snapshot => {
        this.data.topics = snapshot.topics;
        if (snapshot.profile) this.data.topicPositioningProfile = snapshot.profile;
        else delete this.data.topicPositioningProfile;
      },
    });
  }

  async saveManualTopic(title: string, sourceNotePath?: string): Promise<TopicIdea> {
    return this.persistTopicMutation(() => createManualTopic(
      this.data.topics,
      title,
      sourceNotePath,
      () => randomUUID(),
    ));
  }

  async renameTopic(topicId: string, title: string): Promise<void> {
    await this.persistTopicMutation(() => {
      const topic = renameTopicRecord(this.data.topics, topicId, title);
      if (topic.rating) topic.ratingStale = true;
    });
  }

  async setTopicDecision(topicId: string, value: import("./types").TopicDecisionValue, reason = "", correction = ""): Promise<void> {
    await this.persistTopicMutation(() => {
      const topic = this.findTopicById(topicId);
      if (!topic) throw new Error("这条选题已经不存在。");
      Object.assign(topic, setTopicDecision(topic, value, reason, correction, Date.now()));
    });
  }

  async clearTopicDecision(topicId: string): Promise<void> {
    await this.persistTopicMutation(() => {
      const topic = this.findTopicById(topicId);
      if (!topic) throw new Error("这条选题已经不存在。");
      delete topic.decision;
      topic.updatedAt = Date.now();
    });
  }

  async deleteTopic(topicId: string): Promise<void> {
    await this.persistTopicMutation(() => {
      if (!deleteTopicRecord(this.data.topics, topicId)) throw new Error("这条选题已经不存在。");
    });
  }

  async openTopicSource(topicId: string): Promise<void> {
    const topic = this.findTopicById(topicId);
    if (!topic) throw new Error("这条选题已经不存在。");
    const file = topic.sourceNotePath ? this.app.vault.getAbstractFileByPath(topic.sourceNotePath) : null;
    if (!(file instanceof TFile)) throw new Error("来源已移动或删除。");
    await this.app.workspace.getLeaf(false).openFile(file);
  }

  async createWriteRelayClient(): Promise<WriteRelayClient> {
    return createRelayClient(this);
  }

  getRelayAccountBinding(relayUrl: string): RelayAccountBinding | undefined {
    const canonicalUrl = normalizeRelayUrl(relayUrl);
    const binding = this.data.relayAccountBindings?.[canonicalUrl];
    return canReuseRelayAccountBinding(binding, canonicalUrl, this.verifiedRelayUrls.has(canonicalUrl))
      ? binding
      : undefined;
  }

  async bindRelayAccount(binding: RelayAccountBinding): Promise<void> {
    const relayUrl = normalizeRelayUrl(binding.relayUrl);
    const normalized = { ...binding, relayUrl };
    this.data.relayAccountBindings ??= {};
    this.data.relayAccountBindings[relayUrl] = normalized;
    this.verifiedRelayUrls.add(relayUrl);
    await this.persist();
  }

  getCachedWeChatImage(relayUrl: string, accountId: string, sourceSha256: string): WeChatImageCacheEntry | undefined {
    return this.data.wechatImageCache?.[wechatImageCacheKey(relayUrl, accountId, sourceSha256)];
  }

  async cacheWeChatImage(entry: WeChatImageCacheEntry): Promise<void> {
    this.data.wechatImageCache ??= {};
    this.data.wechatImageCache[wechatImageCacheKey(entry.relayUrl, entry.accountId, entry.sourceSha256)] = entry;
    await this.persist();
  }

  async discoverSkills(
    activeFilePath?: string,
    options?: { refresh?: boolean },
  ): Promise<LocalSkill[]> {
    const activeFile = this.app.workspace.getActiveFile();
    const notePath = activeFilePath
      ?? (activeFile instanceof TFile && activeFile.extension === "md" ? activeFile.path : undefined);
    return this.skillIndex.discover(notePath, options);
  }

  async compileThemeSource(source: ThemeCompileSource, agent: import("./types").ChatAgentId, model: string, signal?: AbortSignal) {
    await this.chatRuntime.check(agent);
    return this.chatRuntime.runOneShot({
      agent,
      cwd: this.getVaultBasePath(),
      prompt: buildThemeCompilePrompt(source),
      model,
      signal,
    });
  }

  getVaultBasePath(): string {
    if (!(this.app.vault.adapter instanceof FileSystemAdapter)) {
      throw new Error("WriteX 当前仅支持桌面文件系统 Vault。");
    }
    return this.app.vault.adapter.getBasePath();
  }

  findMarkdownView(filePath: string): MarkdownView | null {
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (active?.file?.path === filePath) return active;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view instanceof MarkdownView && leaf.view.file?.path === filePath) return leaf.view;
    }
    return null;
  }

  async insertImage(filePath: string, asset: ImageAsset): Promise<void> {
    await this.insertImagePath(filePath, asset.filePath);
  }

  async insertImagePath(filePath: string, imagePath: string): Promise<void> {
    const view = this.findMarkdownView(filePath);
    const imageFile = this.app.vault.getAbstractFileByPath(imagePath);
    if (!view || !(imageFile instanceof TFile)) throw new Error("图片或原笔记已经移动，请刷新后重试。");
    const link = this.app.fileManager.generateMarkdownLink(imageFile, filePath);
    view.editor.replaceRange(`\n!${link}\n`, view.editor.getCursor());
    view.editor.focus();
  }

  async importImage(filePath: string, file: File): Promise<ImageAsset> {
    if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) throw new Error("图片必须小于 100 MB。");
    const bytes = await file.arrayBuffer();
    const inspection = inspectImage(bytes, { fileName: file.name, declaredMime: file.type });
    if (!inspection.mimeType || !inspection.complete) {
      throw new Error(`无法通过文件签名确认图片完整性${inspection.issues.length ? `：${inspection.issues.join("；")}` : "。"}`);
    }
    return this.storeImage(filePath, bytes, file.name, inspection.mimeType, { source: "manual" });
  }

  async syncReferencedImages(notePath: string, markdown: string): Promise<number> {
    let added = 0;
    const sync = this.referencedImageSyncChain.then(async () => {
      const candidates = [];
      for (const source of extractMarkdownImageSources(markdown)) {
        if (/^(?:https?:|data:|blob:|app:|write-image:)/i.test(source)) continue;
        const file = this.app.metadataCache.getFirstLinkpathDest(source, notePath);
        if (!(file instanceof TFile)) continue;
        const bytes = await this.app.vault.readBinary(file);
        if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES) continue;
        const inspection = inspectImage(bytes, { fileName: file.name });
        if (!inspection.mimeType || !inspection.complete) continue;
        candidates.push({ filePath: file.path, name: file.name, mimeType: inspection.mimeType });
      }
      added = mergeReferencedImageAssets(this.getNoteState(notePath).assets, candidates);
      if (added) await this.persist();
    });
    this.referencedImageSyncChain = sync.then(() => undefined, () => undefined);
    await sync;
    return added;
  }

  async generateImageWithAgent(
    filePath: string,
    prompt: string,
    messageId?: string,
    signal?: AbortSignal,
    imageSize: ImageSize = this.agentSettings.imageSize,
    referencePaths: string[] = [],
  ): Promise<ImageAsset> {
    const referenceImages = referencePaths.map(path => join(this.getVaultBasePath(), path));
    const outputDirectory = join(
      this.getVaultBasePath(),
      this.app.vault.configDir,
      "plugins",
      this.manifest.id,
      ".write-image-output",
      randomUUID(),
    );
    await mkdir(outputDirectory, { recursive: true });
    try {
      const result = await this.runtime.runImageTurn({
        cwd: this.getVaultBasePath(),
        prompt,
        outputDirectory,
        size: imageSize,
        model: this.agentSettings.codexModel,
        reasoningEffort: this.agentSettings.codexReasoningEffort || undefined,
        ...(referenceImages.length ? { referenceImages } : {}),
        signal,
      });
      const file = await readFile(result.filePath);
      const bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
      const asset = await this.storeImage(filePath, bytes, basename(result.filePath), result.mimeType, {
        source: "generated",
        prompt,
        provider: "agent",
        model: this.agentSettings.codexModel || "Codex 默认模型",
        messageId,
        writeCredits: 0,
      });
      this.imageCapability = "available";
      return asset;
    } catch (error) {
      this.imageCapability = error instanceof CodexImageUnavailableError ? "unavailable" : "unknown";
      throw error;
    } finally {
      await rm(outputDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async generateImageWithOpenAI(
    filePath: string,
    prompt: string,
    messageId?: string,
    imageSize: ImageSize = this.agentSettings.imageSize,
  ): Promise<ImageAsset> {
    const apiKey = await this.getImageApiKey();
    if (!apiKey) throw new Error("请先在 WriteX 设置中保存 OpenAI 图片 API Key。");
    const response = await requestUrl({
      url: "https://api.openai.com/v1/images/generations",
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.agentSettings.imageModel,
        prompt,
        n: 1,
        size: imageSize,
      }),
      throw: false,
    });
    const payload = response.json as {
      data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
      error?: { message?: string };
    };
    if (response.status < 200 || response.status >= 300) {
      throw new Error(payload.error?.message ?? `图片生成失败（HTTP ${response.status}）。`);
    }
    const generated = payload.data?.[0];
    if (!generated) throw new Error("图片 API 没有返回图片。");
    let bytes: ArrayBuffer;
    if (generated.b64_json) {
      const buffer = Buffer.from(generated.b64_json, "base64");
      bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
    } else if (generated.url) {
      const imageResponse = await requestUrl({ url: generated.url, throw: true });
      bytes = imageResponse.arrayBuffer;
    } else {
      throw new Error("图片 API 返回了无法识别的数据格式。");
    }
    const generatedName = `generated-${Date.now()}.png`;
    const inspection = inspectImage(bytes, { fileName: generatedName });
    if (!inspection.mimeType || !inspection.complete) throw new Error("图片 API 返回的文件不是完整、有效的图片。");
    return this.storeImage(filePath, bytes, generatedName, inspection.mimeType, {
      source: "generated",
      prompt,
      provider: "openai-api",
      model: this.agentSettings.imageModel,
      messageId,
      writeCredits: 0,
    });
  }

  async copyImage(asset: ImageAsset): Promise<void> {
    const imageFile = this.app.vault.getAbstractFileByPath(asset.filePath);
    if (!(imageFile instanceof TFile)) throw new Error("图片文件已经移动或删除。");
    const bytes = await this.app.vault.readBinary(imageFile);
    const inspection = inspectImage(bytes, { fileName: imageFile.name, declaredMime: asset.mimeType });
    if (!inspection.mimeType || !inspection.complete) throw new Error("图片文件不完整或无法通过文件签名识别。");
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ [inspection.mimeType]: new Blob([bytes], { type: inspection.mimeType }) }),
      ]);
      return;
    } catch {
      if (inspection.animated) {
        throw new Error("当前剪贴板不能保留这张图片的动画；WriteX 未转换为静态第一帧。请拖入编辑器，或从预览使用安全复制流程。");
      }
      if (!(this.app.vault.adapter instanceof FileSystemAdapter)) throw new Error("当前环境无法复制图片。");
      const electron = require("electron") as {
        clipboard: { writeImage(image: unknown): void };
        nativeImage: { createFromPath(path: string): { isEmpty(): boolean } };
      };
      const image = electron.nativeImage.createFromPath(this.app.vault.adapter.getFullPath(asset.filePath));
      if (image.isEmpty()) throw new Error("当前图片格式无法复制。");
      electron.clipboard.writeImage(image);
    }
  }

  async storeOptimizedGif(
    notePath: string,
    bytes: ArrayBuffer,
    originalPath: string,
    summary: string,
  ): Promise<ImageAsset> {
    const originalName = originalPath.split("/").pop()?.replace(/\.gif$/i, "") || "animation";
    const optimized = await this.storeImage(notePath, bytes, `${originalName}-wechat.gif`, "image/gif", {
      source: "optimized",
      relatedOriginalPath: originalPath,
      optimizationSummary: summary,
      writeCredits: 0,
    });
    if (ensureOriginalAssetPairs(this.getNoteState(notePath).assets, path => {
      const file = this.app.vault.getAbstractFileByPath(path);
      return file instanceof TFile ? { name: file.name } : null;
    })) {
      await this.persist();
    }
    return optimized;
  }

  async getImageApiKey(): Promise<string> {
    return (await this.app.secretStorage.getSecret(IMAGE_KEY_ID)) ?? "";
  }

  async setImageApiKey(value: string): Promise<void> {
    const trimmed = value.trim();
    if (trimmed) await this.app.secretStorage.setSecret(IMAGE_KEY_ID, trimmed);
    else await this.app.secretStorage.setSecret(IMAGE_KEY_ID, "");
    this.data.settings.hasImageApiKey = Boolean(trimmed);
    await this.persist();
  }

  async getRelayKey(): Promise<string> {
    return (await this.app.secretStorage.getSecret(RELAY_KEY_ID)) ?? "";
  }

  async setRelayKey(value: string): Promise<void> {
    const trimmed = value.trim();
    await this.app.secretStorage.setSecret(RELAY_KEY_ID, trimmed);
    this.data.settings.hasRelayKey = Boolean(trimmed);
    await this.persist();
  }

  async getCloudToken(): Promise<string> {
    return (await this.app.secretStorage.getSecret(CLOUD_TOKEN_ID)) ?? "";
  }

  async setCloudToken(value: string): Promise<void> {
    const trimmed = value.trim();
    await this.app.secretStorage.setSecret(CLOUD_TOKEN_ID, trimmed);
    this.data.settings.hasCloudToken = Boolean(trimmed);
    if (!trimmed) {
      this.data.settings.cloudConnectionId = "";
      this.data.settings.cloudAccountName = "";
      this.data.settings.cloudAccountId = "";
    }
    await this.persist();
  }

  async clearCloudCredentials(): Promise<void> {
    await this.app.secretStorage.setSecret(CLOUD_TOKEN_ID, "");
    await this.app.secretStorage.setSecret(CLOUD_INSTALLATION_TOKEN_ID, "");
    this.data.settings.hasCloudToken = false;
    this.data.settings.cloudConnectionId = "";
    this.data.settings.cloudAccountName = "";
    this.data.settings.cloudAccountId = "";
    await this.persist();
  }

  async getOrCreateCloudInstallationToken(): Promise<string> {
    const existing = (await this.app.secretStorage.getSecret(CLOUD_INSTALLATION_TOKEN_ID))?.trim();
    if (existing) return existing;
    const created = `writex-${randomUUID()}-${randomUUID()}`;
    await this.app.secretStorage.setSecret(CLOUD_INSTALLATION_TOKEN_ID, created);
    return created;
  }

  private async loadState(): Promise<void> {
    const initial = await readInitialPluginData(
      await this.loadData(),
      this.app.vault.adapter,
      this.app.vault.configDir,
    );
    this.data = migratePersistedData(initial.data);
    // 侧栏用上次保存的连接标记。读取凭据会唤起系统钥匙串，留给用户发起的服务操作。
    let pairedAssetsChanged = false;
    for (const state of Object.values(this.data.notes)) {
      pairedAssetsChanged = ensureOriginalAssetPairs(state.assets, path => {
        const file = this.app.vault.getAbstractFileByPath(path);
        return file instanceof TFile ? { name: file.name } : null;
      }) || pairedAssetsChanged;
    }
    if (pairedAssetsChanged || initial.source === "legacy") await this.persist();
    if (initial.source === "legacy") {
      new Notice("WriteX 已把旧版数据复制到新插件目录；旧版 data.json 保留未动，可用于回滚。", 10_000);
    }
  }

  private async storeImage(
    notePath: string,
    bytes: ArrayBuffer,
    originalName: string,
    mimeType: string,
    metadata: StoreImageMetadata,
  ): Promise<ImageAsset> {
    if (bytes.byteLength <= 0 || bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("图片必须小于 100 MB。");
    const noteName = safeSegment(notePath.split("/").pop()?.replace(/\.md$/i, "") ?? "note");
    const folder = normalizePath(`attachments/agent/${noteName}`);
    await this.ensureFolder(folder);
    const extension = imageExtension(mimeType, originalName);
    const stem = safeSegment(originalName.replace(/\.[^.]+$/, "")) || metadata.source;
    let candidate = normalizePath(`${folder}/${Date.now()}-${stem}${extension}`);
    let suffix = 1;
    while (this.app.vault.getAbstractFileByPath(candidate)) {
      candidate = normalizePath(`${folder}/${Date.now()}-${stem}-${suffix}${extension}`);
      suffix += 1;
    }
    await this.app.vault.createBinary(candidate, bytes);
    const asset: ImageAsset = {
      id: `asset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      filePath: candidate,
      name: originalName,
      mimeType,
      source: metadata.source,
      createdAt: Date.now(),
      prompt: metadata.prompt,
      provider: metadata.provider,
      model: metadata.model,
      messageId: metadata.messageId,
      writeCredits: metadata.writeCredits,
      relatedOriginalPath: metadata.relatedOriginalPath,
      optimizationSummary: metadata.optimizationSummary,
    };
    this.getNoteState(notePath).assets.unshift(asset);
    await this.persist();
    return asset;
  }

  private async ensureFolder(path: string): Promise<void> {
    let current = "";
    for (const part of normalizePath(path).split("/")) {
      current = current ? `${current}/${part}` : part;
      if (this.app.vault.getAbstractFileByPath(current)) continue;
      try {
        await this.app.vault.createFolder(current);
      } catch (error) {
        if (!this.app.vault.getAbstractFileByPath(current)) throw error;
      }
    }
  }
}

class AgentSettingTab extends PluginSettingTab {
  private pendingApiKey = "";
  private pendingRelayKey = "";
  private pendingCloudAccountName = "";
  private pendingCloudAppid = "";
  private pendingCloudAppsecret = "";
  constructor(app: App, private readonly plugin: ObsidianAgentPlugin) {
    super(app, plugin);
  }

  private createSettingsGroup(containerEl: HTMLElement, title: string): HTMLElement {
    const group = containerEl.createEl("details", { cls: "oa-settings-group" });
    group.createEl("summary", { text: title });
    return group.createDiv({ cls: "oa-settings-group-content" });
  }

  override display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "排版、预览和复制微信格式免配置。使用草稿箱时，选择公众号连接方式。",
    });
    const accountSettings = this.createSettingsGroup(containerEl, "公众号账号设置");
    const topicSettings = this.createSettingsGroup(containerEl, "选题与统计");
    new Setting(topicSettings)
      .setName("每周目标")
      .setDesc("按「统计」中的已发布记录计算。复制和存入草稿箱不计入。")
      .addDropdown(dropdown => {
        for (let count = 1; count <= 7; count += 1) dropdown.addOption(String(count), `${count} 篇`);
        dropdown.setValue(String(this.plugin.data.weeklyGoal ?? 2)).onChange(async value => {
          this.plugin.data.weeklyGoal = Number(value);
          await this.plugin.persist();
        });
      });
    new Setting(topicSettings)
      .setName("本地选题库")
      .setDesc("记录想法、关联文章、标记选题决定。")
      .addButton(button => button.setButtonText("打开选题库").onClick(() => void this.plugin.activateTopicLibrary()));
    const bodySettings = this.createSettingsGroup(containerEl, "图片与封面");
    new Setting(bodySettings)
      .setName("Codex 可执行文件")
      .setDesc("用于生图与可选的排版包编译。留空使用常见安装路径。")
      .addText(text => text
        .setPlaceholder("自动检测")
        .setValue(this.plugin.agentSettings.codexPath)
        .onChange(async value => {
          this.plugin.agentSettings.codexPath = value.trim();
          await this.plugin.persist();
        }))
      .addButton(button => button.setButtonText("检测").onClick(async () => {
        button.setDisabled(true).setButtonText("检测中…");
        try {
          new Notice(`Codex CLI 已检测：${await this.plugin.chatRuntime.check("codex")}`);
        } catch (error) {
          new Notice(errorMessage(error));
        } finally {
          button.setDisabled(false).setButtonText("检测");
        }
      }));
    new Setting(bodySettings)
      .setName("OpenAI 图片 API Key")
      .setDesc(this.plugin.agentSettings.hasImageApiKey ? "密钥保存在 Obsidian 安全存储中。选择 OpenAI 图片 API 生图时按量计费。" : "可选。选择 OpenAI 图片 API 生图时按量计费。")
      .addText(text => {
        text.inputEl.type = "password";
        text.setPlaceholder(this.plugin.agentSettings.hasImageApiKey ? "••••••••" : "sk-…");
        text.onChange(value => { this.pendingApiKey = value; });
      })
      .addButton(button => button.setButtonText("保存").setCta().onClick(async () => {
        if (!this.pendingApiKey.trim()) {
          new Notice("没有输入新的 API Key。");
          return;
        }
        await this.plugin.setImageApiKey(this.pendingApiKey);
        this.pendingApiKey = "";
        new Notice("图片 API Key 已安全保存。");
        this.display();
      }))
      .addExtraButton(button => button.setIcon("trash-2").setTooltip("清除图片 API Key").onClick(async () => {
        await this.plugin.setImageApiKey("");
        new Notice("图片 API Key 已清除。");
        this.display();
      }));
    new Setting(bodySettings)
      .setName("图片模型")
      .setDesc("默认使用 GPT Image 2；也可以填入账号可用的其他图片模型。")
      .addText(text => text.setValue(this.plugin.agentSettings.imageModel).onChange(async value => {
        this.plugin.agentSettings.imageModel = value.trim() || DEFAULT_SETTINGS.imageModel;
        await this.plugin.persist();
      }));
    new Setting(bodySettings)
      .setName("图片尺寸")
      .addDropdown(dropdown => dropdown
        .addOption("1536x1024", "横图 3:2")
        .addOption("1024x1024", "方图 1:1")
        .addOption("1024x1536", "竖图 2:3")
        .setValue(this.plugin.agentSettings.imageSize)
        .onChange(async value => {
          this.plugin.agentSettings.imageSize = value as AgentSettings["imageSize"];
          await this.plugin.persist();
        }));

    const compileSettings = this.createSettingsGroup(containerEl, "排版包编译");
    const agent = this.plugin.agentSettings.activeChatAgent;
    new Setting(compileSettings)
      .setName("编译工具")
      .setDesc("从 Skill、Markdown 或 HTML 编译排版包时使用，执行前需要确认。安装和导入主题包无需编译。")
      .addDropdown(dropdown => {
        for (const [id, label] of Object.entries(AGENT_LABELS)) dropdown.addOption(id, label);
        dropdown.setValue(agent).onChange(async value => {
          this.plugin.agentSettings.activeChatAgent = value as ChatAgentId;
          await this.plugin.persist();
          this.display();
        });
      });
    if (agent !== "codex") {
      const pathKey = agent === "claude" ? "claudePath" : "workbuddyPath";
      new Setting(compileSettings)
        .setName(`${AGENT_LABELS[agent]} 可执行文件`)
        .addText(text => text.setPlaceholder("留空使用常见安装路径")
          .setValue(this.plugin.agentSettings[pathKey]).onChange(async value => {
            this.plugin.agentSettings[pathKey] = value.trim();
            await this.plugin.persist();
          }));
    }
    new Setting(compileSettings)
      .setName(`${AGENT_LABELS[agent]} 模型`)
      .setDesc(agent === "codex" ? "与 Codex 生图共用此模型配置。" : "使用此工具编译排版包的模型。")
      .addText(text => text.setPlaceholder("工具默认模型")
        .setValue(configuredAgentModel(this.plugin.agentSettings, agent)).onChange(async value => {
          setConfiguredAgentModel(this.plugin.agentSettings, agent, value.trim());
          await this.plugin.persist();
        }));

    new Setting(accountSettings)
      .setName("默认作者")
      .setDesc("文章 Frontmatter 中的 author 优先。")
      .addText(text => text
        .setValue(this.plugin.agentSettings.defaultWeChatAuthor)
        .onChange(async value => {
          this.plugin.agentSettings.defaultWeChatAuthor = value.trim();
          await this.plugin.persist();
        }));
    new Setting(accountSettings)
      .setName("同步路线")
      .setDesc("两条路线完全独立，不会自动或静默切换。")
      .addDropdown(dropdown => dropdown
        .addOption("self-hosted", "自建 Relay · 不消耗 WriteX 积分")
        .addOption("write-cloud", "Write Cloud · 免费体验 8 次同步")
        .setValue(this.plugin.agentSettings.syncRoute)
        .onChange(async value => {
          this.plugin.agentSettings.syncRoute = value as AgentSettings["syncRoute"];
          await this.plugin.persist();
          this.display();
        }));

    if (this.plugin.agentSettings.syncRoute === "self-hosted") {
      accountSettings.createEl("p", {
        cls: "setting-item-description",
        text: "AppID/AppSecret 只放在你的固定 IP Relay。自建 Relay 的 WriteX 积分永远为 0；只写草稿箱，不发布。",
      });
      new Setting(accountSettings)
        .setName("Relay URL")
        .setDesc("非本机地址必须使用 HTTPS。")
        .addText(text => text
          .setPlaceholder("https://relay.example.com")
          .setValue(this.plugin.agentSettings.relayUrl)
          .onChange(async value => {
            this.plugin.agentSettings.relayUrl = value.trim();
            await this.plugin.persist();
          }));
      new Setting(accountSettings)
        .setName("Relay Key")
        .setDesc(this.plugin.agentSettings.hasRelayKey ? "有保存记录。点「检查」验证当前连接。" : "凭据存入 Obsidian SecretStorage，排除在 data.json 之外。")
        .addText(text => {
          text.inputEl.type = "password";
          text.setPlaceholder(this.plugin.agentSettings.hasRelayKey ? "••••••••" : "输入 Relay Key");
          text.onChange(value => { this.pendingRelayKey = value; });
        })
        .addButton(button => button.setButtonText("保存").setCta().onClick(async () => {
          if (!this.pendingRelayKey.trim()) {
            new Notice("没有输入新的 Relay Key。");
            return;
          }
          await this.plugin.setRelayKey(this.pendingRelayKey);
          this.pendingRelayKey = "";
          new Notice("Relay Key 已安全保存。");
          this.display();
        }))
        .addExtraButton(button => button.setIcon("trash-2").setTooltip("清除 Relay Key").onClick(async () => {
          await this.plugin.setRelayKey("");
          new Notice("Relay Key 已清除。");
          this.display();
        }));
      new Setting(accountSettings)
        .setName("检查连接")
        .setDesc("只验证 Relay 和微信凭据，不创建素材或草稿。")
        .addButton(button => button.setButtonText("检查").onClick(async () => {
          button.setDisabled(true).setButtonText("检查中…");
          try {
            const result = await verifyRelayConnection(this.plugin);
            await this.plugin.bindRelayAccount({
              relayUrl: normalizeRelayUrl(this.plugin.agentSettings.relayUrl),
              accountId: result.accountId,
              accountName: result.accountName,
              verifiedAt: Date.now(),
            });
            new Notice(`Relay 已连接：${result.accountName} · ${result.protocolVersion}`);
          } catch (error) {
            new Notice(errorMessage(error));
          } finally {
            button.setDisabled(false).setButtonText("检查");
          }
        }));
    } else {
      const cloudSettings = this.createSettingsGroup(containerEl, "WriteX云服务");
      cloudSettings.createEl("p", {
        cls: "setting-item-description",
        text: "无需自己的固定 IP，也无需邀请码或立即注册。首次成功连接公众号后赠送 8 个体验积分；每次同步前明确报价并确认，不会自动发布、群发或静默切换服务。",
      });
      new Setting(cloudSettings)
        .setName("Write Cloud 服务")
        .setDesc(this.plugin.agentSettings.cloudUrl);
      new Setting(cloudSettings)
        .setName("免费体验")
        .setDesc(this.plugin.agentSettings.hasCloudToken
          ? "体验账户有连接记录。使用服务时从 Obsidian SecretStorage 读取凭据。"
          : "开始时余额为 0；第一个公众号真实验证成功后一次性赠送 8 个体验积分。")
        .addButton(button => button
          .setButtonText(this.plugin.agentSettings.hasCloudToken ? "恢复连接" : "开始免费体验")
          .setCta()
          .onClick(async () => {
          button.setDisabled(true).setButtonText("连接中…");
          try {
            const installationToken = await this.plugin.getOrCreateCloudInstallationToken();
            const session = await (await createCloudClient(this.plugin, "")).startTrial(installationToken);
            await this.plugin.setCloudToken(session.accessToken);
            const profile = await (await createCloudClient(this.plugin)).profile();
            new Notice(`Write Cloud 体验账户已连接 · ${profile.credits} 体验积分`);
            this.display();
          } catch (error) {
            new Notice(errorMessage(error));
          } finally {
            button.setDisabled(false).setButtonText(this.plugin.agentSettings.hasCloudToken ? "恢复连接" : "开始免费体验");
          }
        }))
        .addExtraButton(button => button.setIcon("log-out").setTooltip("断开 Write Cloud").onClick(async () => {
          await this.plugin.setCloudToken("");
          new Notice("本机 Write Cloud 会话已断开；匿名安装凭证仍保留，稍后可恢复同一体验账户。");
          this.display();
        }));

      if (this.plugin.agentSettings.hasCloudToken) {
        new Setting(cloudSettings)
          .setName("体验积分")
          .setDesc("只读取体验账户与余额，不调用微信。")
          .addButton(button => button.setButtonText("刷新余额").onClick(async () => {
            button.setDisabled(true).setButtonText("读取中…");
            try {
              const profile = await (await createCloudClient(this.plugin)).profile();
              new Notice(`${profile.displayName}：${profile.credits} 体验积分`);
            } catch (error) {
              new Notice(errorMessage(error));
            } finally {
              button.setDisabled(false).setButtonText("刷新余额");
            }
          }));
        new Setting(cloudSettings)
          .setName("撤销当前设备")
          .setDesc("撤销服务端当前安装凭证和该体验账户全部设备会话，并清除本机凭证。此设备不能再恢复同一体验账户；不会删除已产生的草稿记录。")
          .addButton(button => button.setButtonText("撤销并清除").setWarning().onClick(async () => {
            if (!window.confirm("撤销后，当前设备和同一体验账户的全部会话都会失效；本机匿名安装凭证也会清除。继续吗？")) return;
            button.setDisabled(true).setButtonText("撤销中…");
            try {
              const installationToken = await this.plugin.getOrCreateCloudInstallationToken();
              await (await createCloudClient(this.plugin)).revokeCurrentInstallation(installationToken);
              await this.plugin.clearCloudCredentials();
              new Notice("当前设备与全部体验会话已撤销，本机凭证已清除。");
              this.display();
            } catch (error) {
              new Notice(errorMessage(error));
            } finally {
              button.setDisabled(false).setButtonText("撤销并清除");
            }
          }));
        new Setting(accountSettings)
          .setName("公众号名称")
          .setDesc(this.plugin.agentSettings.cloudConnectionId
            ? `已验证：${this.plugin.agentSettings.cloudAccountName}`
            : "只用于你在 WriteX 中识别目标公众号。")
          .addText(text => text
            .setPlaceholder("我的公众号")
            .onChange(value => { this.pendingCloudAccountName = value; }));
        new Setting(accountSettings)
          .setName("公众号 AppID")
          .setDesc("点击下方按钮前不会发送。")
          .addText(text => text
            .setPlaceholder("wx…")
            .onChange(value => { this.pendingCloudAppid = value; }));
        new Setting(accountSettings)
          .setName("公众号 AppSecret")
          .setDesc("点击“保存到 Write Cloud 并验证”后会加密存入测试服务；不会进入 Vault 或 data.json。")
          .addText(text => {
            text.inputEl.type = "password";
            text.setPlaceholder("输入 AppSecret");
            text.onChange(value => { this.pendingCloudAppsecret = value; });
          })
          .addButton(button => button.setButtonText("保存到 Write Cloud 并验证").setCta().onClick(async () => {
            if (!this.pendingCloudAccountName.trim() || !this.pendingCloudAppid.trim() || !this.pendingCloudAppsecret.trim()) {
              new Notice("请完整填写公众号名称、AppID 和 AppSecret。");
              return;
            }
            button.setDisabled(true).setButtonText("加密保存并验证中…");
            try {
              const client = await createCloudClient(this.plugin);
              const connection = await client.addConnection(
                this.pendingCloudAccountName,
                this.pendingCloudAppid,
                this.pendingCloudAppsecret,
              );
              const verified = await client.verifyConnection(connection.id);
              this.plugin.agentSettings.cloudConnectionId = verified.id;
              this.plugin.agentSettings.cloudAccountName = verified.accountName;
              this.plugin.agentSettings.cloudAccountId = verified.accountId ?? "";
              await this.plugin.persist();
              this.pendingCloudAccountName = "";
              this.pendingCloudAppid = "";
              this.pendingCloudAppsecret = "";
              new Notice(verified.trialGranted
                ? `公众号已验证：${verified.accountName} · 已赠送 ${verified.grantedCredits} 个体验积分 · 余额 ${verified.balance}`
                : `公众号已验证：${verified.accountName} · 该公众号不重复赠送体验积分 · 余额 ${verified.balance}`);
              this.display();
            } catch (error) {
              new Notice(errorMessage(error));
            } finally {
              button.setDisabled(false).setButtonText("保存到 Write Cloud 并验证");
            }
          }));
        if (this.plugin.agentSettings.cloudConnectionId) {
          new Setting(accountSettings)
            .setName("删除云端公众号连接")
            .setDesc("会从 Write Cloud 删除该连接并擦除加密保存的 AppSecret。若存在进行中的同步或待人工核查结果，会拒绝删除以避免丢失处理依据。")
            .addButton(button => button.setButtonText("删除连接与 AppSecret").setWarning().onClick(async () => {
              const accountName = this.plugin.agentSettings.cloudAccountName || "当前公众号";
              if (!window.confirm(`删除“${accountName}”的 Write Cloud 连接及 AppSecret？已完成的草稿记录不会删除。`)) return;
              button.setDisabled(true).setButtonText("删除中…");
              try {
                await (await createCloudClient(this.plugin)).deleteConnection(this.plugin.agentSettings.cloudConnectionId);
                this.plugin.agentSettings.cloudConnectionId = "";
                this.plugin.agentSettings.cloudAccountName = "";
                this.plugin.agentSettings.cloudAccountId = "";
                await this.plugin.persist();
                new Notice("云端公众号连接与 AppSecret 已删除。");
                this.display();
              } catch (error) {
                new Notice(errorMessage(error));
              } finally {
                button.setDisabled(false).setButtonText("删除连接与 AppSecret");
              }
            }));
        }
      }
    }
  }
}

function safeSegment(value: string): string {
  return value.replace(/[\\/:*?"<>|#^[\]]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80);
}

function imageExtension(mimeType: string, name: string): string {
  if (mimeType === "image/jpeg") return ".jpg";
  if (mimeType === "image/webp") return ".webp";
  if (mimeType === "image/gif") return ".gif";
  if (mimeType === "image/png") return ".png";
  if (mimeType === "image/bmp") return ".bmp";
  if (mimeType === "image/tiff") return ".tiff";
  if (mimeType === "image/heic") return ".heic";
  if (mimeType === "image/avif") return ".avif";
  const original = name.match(/\.(png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i)?.[0];
  return original?.toLowerCase() ?? ".png";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
