import { isBlockStyle, type BlockStyle } from "./blockStyle.ts";

export interface CursorPosition {
  line: number;
  ch: number;
}

export interface SelectionContext {
  filePath: string;
  fileName: string;
  text: string;
  from: CursorPosition;
  to: CursorPosition;
  capturedAt: number;
}

export type MessageRole = "user" | "assistant";
export type MessageKind = "text" | "image";
export type ChatMode = "chat" | "plan";
export type ChatAgentId = "codex" | "claude" | "workbuddy";
export type CodexReasoningEffort = "" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

export interface ChatSkillSnapshot {
  name: string;
  path: string;
  sourceHash: string;
}

export interface WritingStyleSourceRef {
  kind: "note" | "selection";
  filePath?: string;
  sourceHash: string;
  capturedAt: number;
  characterCount: number;
  includedChars: number;
}

export interface WritingStyleSkillExport {
  path: string;
  contentHash: string;
  exportedAt: number;
}

export interface WritingStyleProfile {
  markdown: string;
  sources: WritingStyleSourceRef[];
  revision: number;
  agent: ChatAgentId;
  model: string;
  createdAt: number;
  updatedAt: number;
  lastSkillExport?: WritingStyleSkillExport;
}

export interface WritingStyleSnapshot {
  revision: number;
  sourceHash: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  filePath: string;
  mimeType: string;
  byteLength: number;
  kind: "image" | "file";
}

export interface ChatAttachmentContext extends ChatAttachment {
  absolutePath: string;
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  kind: MessageKind;
  content: string;
  createdAt: number;
  context?: SelectionContext;
  attachments?: ChatAttachment[];
  assetId?: string;
  mode?: ChatMode;
  agent?: ChatAgentId;
  model?: string;
  reasoningEffort?: Exclude<CodexReasoningEffort, "">;
  webSearchCount?: number;
  relatedNotePaths?: string[];
  skill?: ChatSkillSnapshot;
  writingStyle?: WritingStyleSnapshot;
  feedback?: "up" | "down";
}

export interface ChatFeedbackMemoryEntry {
  messageId: string;
  rating: "up" | "down";
  createdAt: number;
  agent: ChatAgentId;
  model?: string;
  skillName?: string;
  requestChars: number;
  responseChars: number;
  paragraphCount: number;
  listItemCount: number;
}

export type TopicStatus = "idea" | "writing" | "done";
export type TopicSourceKind = "manual" | "chat";
export type TopicDecisionValue = "adopt" | "defer" | "dismiss";
export interface TopicRating {
  stars: 1 | 2 | 3 | 4 | 5;
  detail: string;
  suggestion?: string;
  agent: ChatAgentId;
  model: string;
  profileHash: string;
  analyzedAt: number;
}
export interface TopicDecision {
  value: TopicDecisionValue;
  reason?: string;
  correction?: string;
  updatedAt: number;
}
export interface TopicPositioningProfile {
  path: string;
  contentHash: string;
  updatedAt: number;
}
export interface DiscoveredAgentModels {
  fetchedAt: number;
  models: Array<{ value: string; label: string }>;
}

export interface TopicIdea {
  id: string;
  title: string;
  content: string;
  sourceKind: TopicSourceKind;
  sourceNotePath?: string;
  articleNotePath?: string;
  sourceMessageId?: string;
  sourceAgent?: ChatAgentId;
  sourceModel?: string;
  createdAt: number;
  updatedAt: number;
  status?: TopicStatus;
  rating?: TopicRating;
  ratingStale?: boolean;
  decision?: TopicDecision;
}

export interface ArchivedConversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  codexThreadId?: string;
  agentSessions?: Partial<Record<ChatAgentId, string>>;
}

export interface SkillRenderResult {
  html: string;
  sourceHash: string;
  skillPath: string;
  skillName: string;
  themeId: string;
  generatedAt: number;
  validationSummary?: string;
}

export type AssetSource = "generated" | "manual" | "original" | "optimized";
export type ImageProvider = "agent" | "openai-api" | "write-cloud";
export type ImageCapability = "unknown" | "available" | "unavailable";
export type ImageSize = "1024x1024" | "1536x1024" | "1024x1536";
export type SyncRoute = "self-hosted" | "write-cloud";

export interface ImageAsset {
  id: string;
  filePath: string;
  name: string;
  mimeType: string;
  source: AssetSource;
  createdAt: number;
  prompt?: string;
  provider?: ImageProvider;
  model?: string;
  messageId?: string;
  writeCredits?: number;
  relatedOriginalPath?: string;
  relatedOptimizedPath?: string;
  optimizationSummary?: string;
}

export interface ReferencedImageCandidate {
  filePath: string;
  name: string;
  mimeType: string;
}

export function mergeReferencedImageAssets(
  assets: ImageAsset[],
  candidates: ReferencedImageCandidate[],
  createId: () => string = () => `asset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  now: () => number = Date.now,
): number {
  const knownPaths = new Set(assets.map(asset => asset.filePath));
  let added = 0;
  for (const candidate of candidates) {
    if (knownPaths.has(candidate.filePath)) continue;
    assets.unshift({
      id: createId(),
      filePath: candidate.filePath,
      name: candidate.name,
      mimeType: candidate.mimeType,
      source: "manual",
      createdAt: now(),
      writeCredits: 0,
    });
    knownPaths.add(candidate.filePath);
    added += 1;
  }
  return added;
}

export function ensureOriginalAssetPairs(
  assets: ImageAsset[],
  resolveOriginal: (path: string) => { name: string; mimeType?: string } | null,
  createId: () => string = () => `asset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
): boolean {
  let changed = false;
  for (const optimized of assets.filter(asset => asset.source === "optimized" && asset.relatedOriginalPath)) {
    const originalPath = optimized.relatedOriginalPath!;
    const file = resolveOriginal(originalPath);
    if (!file) continue;
    const existing = assets.find(asset => asset.source === "original" && asset.filePath === originalPath);
    if (existing) {
      if (existing.relatedOptimizedPath !== optimized.filePath) {
        existing.relatedOptimizedPath = optimized.filePath;
        changed = true;
      }
      continue;
    }
    const optimizedIndex = assets.indexOf(optimized);
    assets.splice(optimizedIndex + 1, 0, {
      id: createId(),
      filePath: originalPath,
      name: file.name,
      mimeType: file.mimeType ?? "image/gif",
      source: "original",
      createdAt: optimized.createdAt,
      relatedOptimizedPath: optimized.filePath,
      writeCredits: 0,
    });
    changed = true;
  }
  return changed;
}

export function canRegenerateImage<T extends Pick<ImageAsset, "source" | "prompt">>(
  asset: T,
): asset is T & { source: "generated"; prompt: string } {
  return asset.source === "generated" && Boolean(asset.prompt?.trim());
}

export type ArticleStructure = "情绪弧线" | "七段式递进" | "漏斗式教程" | "剥洋葱";

export interface ArticleMaterial {
  id: string;
  question: string;
  answer: string;
  sectionId?: string;
  source: "opening" | "journalist" | "paste" | "body";
  createdAt: number;
}

export interface ArticleSection {
  id: string;
  title: string;
  job: string;
  role: string;
  plan: number;
}

export interface ArticleCheckSection {
  id: string;
  actual: number | null;
  issues: string[];
  image?: { what: string; why: string };
}

export interface ArticleCheck {
  checkedAt: number;
  bodyHash: string;
  agent: ChatAgentId;
  model: string;
  sections: ArticleCheckSection[];
  golds: Array<{ text: string; sectionId: string }>;
  titles: string[];
  digest: string;
  lands?: string[];
  thesis?: string;
  // v0.9.2 金句是按骨架逐节找的（golds 的 sectionId 对应当前骨架）。
  skeletonGolds?: boolean;
}

export interface ArticleState {
  thesis: string;
  structure: ArticleStructure;
  sections: ArticleSection[];
  materials: ArticleMaterial[];
  check?: ArticleCheck;
  title?: string;
  coverSource?: string;
  coverOverlay?: boolean;
  // v0.9 写作对话里的「骨架」开关（默认关）：开着时每轮对话都带上骨架。
  skeletonOn?: boolean;
  pendingOpening?: { stage: number; question: string; why: string };
  titleCandidates?: string[];
  updatedAt: number;
}

export interface StyleKitRecord {
  id: string;
  name: string;
  prompt: string;
  refs: string[];
}

export interface DeliveryLogEntry {
  notePath: string;
  at: number;
  kind: "sync" | "copy" | "published";
  chars?: number;
}

export interface NoteState {
  article?: ArticleState;
  messages: ChatMessage[];
  assets: ImageAsset[];
  codexThreadId?: string;
  agentSessions?: Partial<Record<ChatAgentId, string>>;
  archivedConversations?: ArchivedConversation[];
  activeSkillPath?: string;
  renderSkillPath?: string;
  previewMode?: "live" | "skill";
  skillRender?: SkillRenderResult;
  themeId?: string;
  articleLayout?: "source" | "auto";
  layoutPalette?: string;
  blockStyles?: Record<string, BlockStyle>;
  writingStyleEnabled?: boolean;
}

export interface AgentSettings {
  activeChatAgent: ChatAgentId;
  codexPath: string;
  codexModel: string;
  codexReasoningEffort: CodexReasoningEffort;
  codexWebSearchEnabled: boolean;
  claudePath: string;
  claudeModel: string;
  claudeEffort: "" | "low" | "medium" | "high" | "xhigh" | "max" | "ultracode";
  workbuddyPath: string;
  workbuddyModel: string;
  workbuddyEffort: "" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  defaultArticleStructure: "" | ArticleStructure;
  // 飞机稿用的写作技能（SKILL.md 路径）；空 = 自动找 khazix-writer。
  draftSkillPath: string;
  showEmotionBand: boolean;
  showThesisLands: boolean;
  topicAnalysisAgent: ChatAgentId;
  topicAnalysisModel: string;
  maxContextChars: number;
  imageModel: string;
  imageSize: ImageSize;
  hasImageApiKey: boolean;
  // 写作 API（可选）：作者自己的 Claude 兼容中转；只在 writingProvider 为 "api" 时用于写作面板。
  writingProvider: "agent" | "api";
  writingApiBaseUrl: string;
  writingApiModel: string;
  hasWritingApiKey: boolean;
  syncRoute: SyncRoute;
  relayUrl: string;
  defaultWeChatAuthor: string;
  hasRelayKey: boolean;
  cloudUrl: string;
  hasCloudToken: boolean;
  cloudConnectionId: string;
  cloudAccountName: string;
  cloudAccountId: string;
}

export interface PersistedData {
  version: 6;
  settings: AgentSettings;
  notes: Record<string, NoteState>;
  topics: TopicIdea[];
  feedbackMemory?: ChatFeedbackMemoryEntry[];
  wechatImageCache?: Record<string, WeChatImageCacheEntry>;
  relayAccountBindings?: Record<string, RelayAccountBinding>;
  writingStyleProfile?: WritingStyleProfile;
  topicPositioningProfile?: TopicPositioningProfile;
  discoveredAgentModels?: Partial<Record<ChatAgentId, DiscoveredAgentModels>>;
  themePalettes?: Record<string, string>;
  layoutPresets?: Array<{ name: string; themeId: string; paletteId: string; mode: "source" | "auto" }>;
  weeklyGoal?: number;
  deliveryLog?: DeliveryLogEntry[];
  deliveredArticles?: Record<string, { chars: number; firstAt: number; lastAt: number }>;
  // v0.8：只记真正发表过的文章（点「已发布」或已归进「已发布」文件夹）；成长与每周目标都只看它。
  publishedArticles?: Record<string, { chars: number; at: number }>;
  // 风格包：固定画风提示词 + 参考图（Vault 路径），配图和封面都可以用。
  styleKits?: StyleKitRecord[];
  activeStyleKit?: string;
}

export interface WeChatImageCacheEntry {
  sourceSha256: string;
  uploadSha256: string;
  url: string;
  accountId: string;
  relayUrl: string;
  cachedAt: number;
}

export interface RelayAccountBinding {
  accountId: string;
  accountName: string;
  relayUrl: string;
  verifiedAt: number;
}

export const DEFAULT_SETTINGS: AgentSettings = {
  activeChatAgent: "codex",
  codexPath: "",
  codexModel: "",
  codexReasoningEffort: "",
  codexWebSearchEnabled: false,
  claudePath: "",
  claudeModel: "",
  claudeEffort: "",
  workbuddyPath: "",
  workbuddyModel: "",
  workbuddyEffort: "",
  defaultArticleStructure: "",
  draftSkillPath: "",
  showEmotionBand: true,
  showThesisLands: true,
  topicAnalysisAgent: "codex",
  topicAnalysisModel: "",
  maxContextChars: 30000,
  imageModel: "gpt-image-2",
  imageSize: "1536x1024",
  hasImageApiKey: false,
  writingProvider: "agent",
  writingApiBaseUrl: "",
  writingApiModel: "",
  hasWritingApiKey: false,
  syncRoute: "self-hosted",
  relayUrl: "",
  defaultWeChatAuthor: "",
  hasRelayKey: false,
  cloudUrl: "https://cloud.write.pakcochan.com",
  hasCloudToken: false,
  cloudConnectionId: "",
  cloudAccountName: "",
  cloudAccountId: "",
};

export function migrateSettings(value: Partial<AgentSettings> | null | undefined): AgentSettings {
  const settings = { ...DEFAULT_SETTINGS, ...(value ?? {}) };
  if (!["codex", "claude", "workbuddy"].includes(settings.activeChatAgent)) settings.activeChatAgent = "codex";
  if (typeof settings.codexModel !== "string") settings.codexModel = "";
  if (typeof settings.claudeModel !== "string") settings.claudeModel = "";
  if (typeof settings.workbuddyModel !== "string") settings.workbuddyModel = "";
  if (!["codex", "claude", "workbuddy"].includes(settings.topicAnalysisAgent)) settings.topicAnalysisAgent = "codex";
  if (typeof settings.topicAnalysisModel !== "string") settings.topicAnalysisModel = "";
  if (!["", "low", "medium", "high", "xhigh", "max", "ultra"].includes(settings.codexReasoningEffort)) settings.codexReasoningEffort = "";
  if (typeof settings.codexWebSearchEnabled !== "boolean") settings.codexWebSearchEnabled = false;
  if (!["", "low", "medium", "high", "xhigh", "max", "ultracode"].includes(settings.claudeEffort)) settings.claudeEffort = "";
  if (!["", "minimal", "low", "medium", "high", "xhigh", "max"].includes(settings.workbuddyEffort)) settings.workbuddyEffort = "";
  if (!["", "情绪弧线", "七段式递进", "漏斗式教程", "剥洋葱"].includes(settings.defaultArticleStructure)) settings.defaultArticleStructure = "";
  if (typeof settings.draftSkillPath !== "string") settings.draftSkillPath = "";
  if (settings.writingProvider !== "api") settings.writingProvider = "agent";
  if (typeof settings.writingApiBaseUrl !== "string") settings.writingApiBaseUrl = "";
  if (typeof settings.writingApiModel !== "string") settings.writingApiModel = "";
  if (typeof settings.showEmotionBand !== "boolean") settings.showEmotionBand = true;
  if (typeof settings.showThesisLands !== "boolean") settings.showThesisLands = true;
  if (!["1024x1024", "1536x1024", "1024x1536"].includes(settings.imageSize)) settings.imageSize = DEFAULT_SETTINGS.imageSize;
  if (!["self-hosted", "write-cloud"].includes(settings.syncRoute)) settings.syncRoute = "self-hosted";
  if (typeof settings.cloudUrl !== "string" || !settings.cloudUrl.trim()) settings.cloudUrl = DEFAULT_SETTINGS.cloudUrl;
  return settings;
}

export function moveNoteStatePath(
  notes: Record<string, NoteState>,
  oldPath: string,
  newPath: string,
): boolean {
  if (!oldPath || !newPath || oldPath === newPath || !notes[oldPath] || notes[newPath]) return false;
  notes[newPath] = notes[oldPath];
  delete notes[oldPath];
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function migrateWritingStyleProfile(value: unknown): WritingStyleProfile | undefined {
  if (!isRecord(value) || typeof value.markdown !== "string" || !value.markdown.trim()) return undefined;
  const sources = Array.isArray(value.sources) ? value.sources.filter(isRecord).flatMap(source => {
    if ((source.kind !== "note" && source.kind !== "selection") || typeof source.sourceHash !== "string") return [];
    return [{
      kind: source.kind,
      ...(typeof source.filePath === "string" && source.filePath ? { filePath: source.filePath } : {}),
      sourceHash: source.sourceHash,
      capturedAt: typeof source.capturedAt === "number" ? source.capturedAt : 0,
      characterCount: typeof source.characterCount === "number" ? source.characterCount : 0,
      includedChars: typeof source.includedChars === "number" ? source.includedChars : 0,
    } satisfies WritingStyleSourceRef];
  }) : [];
  const agent: ChatAgentId = value.agent === "claude" || value.agent === "workbuddy" ? value.agent : "codex";
  const lastSkillExport = isRecord(value.lastSkillExport) && typeof value.lastSkillExport.path === "string" && typeof value.lastSkillExport.contentHash === "string"
    ? { path: value.lastSkillExport.path, contentHash: value.lastSkillExport.contentHash, exportedAt: typeof value.lastSkillExport.exportedAt === "number" ? value.lastSkillExport.exportedAt : 0 }
    : undefined;
  return {
    markdown: value.markdown,
    sources,
    revision: typeof value.revision === "number" && value.revision > 0 ? Math.floor(value.revision) : 1,
    agent,
    model: typeof value.model === "string" ? value.model : "默认",
    createdAt: typeof value.createdAt === "number" ? value.createdAt : 0,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
    ...(lastSkillExport ? { lastSkillExport } : {}),
  };
}

function migrateTopicRating(value: unknown): TopicRating | undefined {
  if (!isRecord(value)
    || typeof value.stars !== "number" || !Number.isInteger(value.stars) || value.stars < 1 || value.stars > 5
    || typeof value.detail !== "string" || !value.detail.trim()
    || !["codex", "claude", "workbuddy"].includes(value.agent as string)
    || typeof value.model !== "string"
    || typeof value.profileHash !== "string" || !value.profileHash.trim()
    || typeof value.analyzedAt !== "number" || !Number.isFinite(value.analyzedAt)) return undefined;
  return {
    stars: value.stars as TopicRating["stars"],
    detail: value.detail.trim(),
    ...(typeof value.suggestion === "string" && value.suggestion.trim() ? { suggestion: value.suggestion.trim() } : {}),
    agent: value.agent as ChatAgentId,
    model: value.model,
    profileHash: value.profileHash,
    analyzedAt: value.analyzedAt,
  };
}

function migrateTopicDecision(value: unknown): TopicDecision | undefined {
  if (!isRecord(value)
    || !["adopt", "defer", "dismiss"].includes(value.value as string)
    || typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt)) return undefined;
  return {
    value: value.value as TopicDecisionValue,
    ...(typeof value.reason === "string" && value.reason.trim() ? { reason: value.reason.trim() } : {}),
    ...(typeof value.correction === "string" && value.correction.trim() ? { correction: value.correction.trim() } : {}),
    updatedAt: value.updatedAt,
  };
}

const STRUCTURES: ArticleStructure[] = ["情绪弧线", "七段式递进", "漏斗式教程", "剥洋葱"];
const clampPlan = (value: number): number => Math.max(-5, Math.min(5, Math.round(value)));

export function migrateArticleState(value: unknown): ArticleState | undefined {
  if (!isRecord(value)) return undefined;
  const sections = Array.isArray(value.sections) ? value.sections.filter(isRecord).flatMap(section => (
    typeof section.id === "string" && typeof section.title === "string"
      ? [{ id: section.id, title: section.title, job: typeof section.job === "string" ? section.job : "", role: typeof section.role === "string" ? section.role : "", plan: typeof section.plan === "number" && Number.isFinite(section.plan) ? clampPlan(section.plan) : 0 }]
      : [])) : [];
  const materials = Array.isArray(value.materials) ? value.materials.filter(isRecord).flatMap(material => (
    typeof material.id === "string" && typeof material.answer === "string" && material.answer.trim()
      ? [{
        id: material.id,
        question: typeof material.question === "string" ? material.question : "",
        answer: material.answer,
        ...(typeof material.sectionId === "string" && material.sectionId ? { sectionId: material.sectionId } : {}),
        source: (["opening", "journalist", "paste", "body"].includes(material.source as string) ? material.source : "journalist") as ArticleMaterial["source"],
        createdAt: typeof material.createdAt === "number" ? material.createdAt : 0,
      }]
      : [])) : [];
  return {
    thesis: typeof value.thesis === "string" ? value.thesis : "",
    structure: STRUCTURES.includes(value.structure as ArticleStructure) ? value.structure as ArticleStructure : "情绪弧线",
    sections,
    materials,
    ...(isRecord(value.check) && Array.isArray(value.check.sections) ? { check: value.check as unknown as ArticleCheck } : {}),
    ...(typeof value.title === "string" && value.title.trim() ? { title: value.title.trim().slice(0, 64) } : {}),
    ...(typeof value.coverSource === "string" && value.coverSource ? { coverSource: value.coverSource } : {}),
    ...(typeof value.coverOverlay === "boolean" ? { coverOverlay: value.coverOverlay } : {}),
    ...(typeof value.skeletonOn === "boolean" ? { skeletonOn: value.skeletonOn } : {}),
    ...(isRecord(value.pendingOpening) && typeof value.pendingOpening.question === "string" && typeof value.pendingOpening.stage === "number"
      ? { pendingOpening: { stage: value.pendingOpening.stage, question: value.pendingOpening.question, why: typeof value.pendingOpening.why === "string" ? value.pendingOpening.why : "" } }
      : {}),
    ...(Array.isArray(value.titleCandidates) ? { titleCandidates: value.titleCandidates.filter((item): item is string => typeof item === "string").slice(0, 8) } : {}),
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
  };
}

function migrateTopic(value: Record<string, unknown>): TopicIdea {
  const { rating: rawRating, decision: rawDecision, ratingStale: rawRatingStale, ...legacy } = value;
  const rating = migrateTopicRating(rawRating);
  const decision = migrateTopicDecision(rawDecision);
  return {
    ...legacy,
    sourceKind: value.sourceKind === "manual" ? "manual" : "chat",
    ...(rating ? { rating, ...(typeof rawRatingStale === "boolean" ? { ratingStale: rawRatingStale } : {}) } : {}),
    ...(decision ? { decision } : {}),
  } as unknown as TopicIdea;
}

export function migratePersistedData(value: unknown): PersistedData {
  const source = isRecord(value) ? structuredClone(value) : {};
  delete source.writingStyleProfile;
  const rawWritingStyleProfile = isRecord(value) ? value.writingStyleProfile : undefined;
  const rawNotes = isRecord(source.notes) ? source.notes : {};
  const notes: Record<string, NoteState> = {};
  for (const [path, rawNote] of Object.entries(rawNotes)) {
    const note = isRecord(rawNote) ? rawNote : {};
    const { writingStyleEnabled: rawWritingStyleEnabled, article: rawArticle, blockStyles, layoutPalette, ...legacyNote } = note;
    const article = migrateArticleState(rawArticle);
    const legacyRender = isRecord(note.skillRender) ? note.skillRender : undefined;
    const inferredTheme = typeof note.themeId === "string" && note.themeId.trim()
      ? note.themeId
      : typeof legacyRender?.themeId === "string" && legacyRender.themeId.trim()
        ? legacyRender.themeId
        : "default";
    notes[path] = {
      ...legacyNote,
      ...(typeof layoutPalette === "string" ? { layoutPalette } : {}),
      ...(isRecord(blockStyles) ? { blockStyles: Object.fromEntries(Object.entries(blockStyles).filter(
        ([key, style]) => /^b[a-f0-9]{24}$/.test(key) && isBlockStyle(style),
      )) } : {}),
      messages: Array.isArray(note.messages) ? note.messages as ChatMessage[] : [],
      assets: Array.isArray(note.assets) ? note.assets as ImageAsset[] : [],
      themeId: inferredTheme,
      ...(typeof rawWritingStyleEnabled === "boolean" ? { writingStyleEnabled: rawWritingStyleEnabled } : {}),
      ...(article ? { article } : {}),
    } as NoteState;
  }
  const topics = Array.isArray(source.topics)
    ? source.topics.filter(isRecord).map(migrateTopic)
    : [];
  const writingStyleProfile = migrateWritingStyleProfile(rawWritingStyleProfile);
  const presets = source.layoutPresets;
  delete source.layoutPresets;
  const rawWeeklyGoal = source.weeklyGoal;
  const rawDeliveryLog = source.deliveryLog;
  const rawDelivered = source.deliveredArticles;
  const rawPublished = source.publishedArticles;
  const rawKits = source.styleKits;
  const rawActiveKit = source.activeStyleKit;
  delete source.publishedArticles;
  delete source.styleKits;
  delete source.activeStyleKit;
  delete source.weeklyGoal;
  delete source.deliveryLog;
  delete source.deliveredArticles;
  const rawPositioning = isRecord(value) ? value.topicPositioningProfile : undefined;
  const topicPositioningProfile = isRecord(rawPositioning) && typeof rawPositioning.path === "string" && rawPositioning.path.trim() && typeof rawPositioning.contentHash === "string"
    ? { path: rawPositioning.path, contentHash: rawPositioning.contentHash, updatedAt: typeof rawPositioning.updatedAt === "number" ? rawPositioning.updatedAt : 0 }
    : undefined;
  const rawCatalog = isRecord(value) && isRecord(value.discoveredAgentModels) ? value.discoveredAgentModels : {};
  const discoveredAgentModels = Object.fromEntries(["codex", "claude", "workbuddy"].flatMap(agent => {
    const entry = rawCatalog[agent];
    if (!isRecord(entry) || !Array.isArray(entry.models)) return [];
    const models = entry.models.filter(isRecord).flatMap(model => typeof model.value === "string" && model.value.trim()
      ? [{ value: model.value.trim(), label: typeof model.label === "string" && model.label.trim() ? model.label.trim() : model.value.trim() }]
      : []);
    return [[agent, { fetchedAt: typeof entry.fetchedAt === "number" ? entry.fetchedAt : 0, models }]];
  })) as Partial<Record<ChatAgentId, DiscoveredAgentModels>>;
  return {
    ...source,
    version: 6,
    settings: migrateSettings(isRecord(source.settings) ? source.settings as Partial<AgentSettings> : undefined),
    notes,
    topics,
    feedbackMemory: Array.isArray(source.feedbackMemory) ? source.feedbackMemory as ChatFeedbackMemoryEntry[] : [],
    wechatImageCache: isRecord(source.wechatImageCache) ? source.wechatImageCache as Record<string, WeChatImageCacheEntry> : {},
    relayAccountBindings: isRecord(source.relayAccountBindings) ? source.relayAccountBindings as Record<string, RelayAccountBinding> : {},
    ...(writingStyleProfile ? { writingStyleProfile } : {}),
    ...(topicPositioningProfile ? { topicPositioningProfile } : {}),
    ...(Object.keys(discoveredAgentModels).length ? { discoveredAgentModels } : {}),
    ...(Array.isArray(presets) ? { layoutPresets: presets.filter(isRecord).flatMap(preset =>
      typeof preset.name === "string" && preset.name.trim() && typeof preset.themeId === "string" && preset.themeId
        && typeof preset.paletteId === "string" && (preset.mode === "source" || preset.mode === "auto")
        ? [{ name: preset.name, themeId: preset.themeId, paletteId: preset.paletteId, mode: preset.mode }]
        : []) } : {}),
    ...(typeof rawWeeklyGoal === "number" && Number.isFinite(rawWeeklyGoal) ? { weeklyGoal: Math.max(1, Math.min(7, Math.round(rawWeeklyGoal))) } : {}),
    ...(Array.isArray(rawDeliveryLog) ? { deliveryLog: rawDeliveryLog.filter(isRecord).flatMap(entry => (
      typeof entry.notePath === "string" && typeof entry.at === "number" && (entry.kind === "sync" || entry.kind === "copy" || entry.kind === "published")
        ? [{ notePath: entry.notePath, at: entry.at, kind: entry.kind, ...(typeof entry.chars === "number" ? { chars: entry.chars } : {}) } as DeliveryLogEntry]
        : [])).slice(-400) } : {}),
    ...(isRecord(rawDelivered) ? { deliveredArticles: Object.fromEntries(Object.entries(rawDelivered).flatMap(([path, item]) => (
      isRecord(item) && typeof item.chars === "number" ? [[path, { chars: Math.max(0, Math.round(item.chars)), firstAt: typeof item.firstAt === "number" ? item.firstAt : 0, lastAt: typeof item.lastAt === "number" ? item.lastAt : 0 }]] : []))) } : {}),
    ...(isRecord(rawPublished) ? { publishedArticles: Object.fromEntries(Object.entries(rawPublished).flatMap(([path, item]) => (
      isRecord(item) && typeof item.chars === "number" && typeof item.at === "number" ? [[path, { chars: Math.max(0, Math.round(item.chars)), at: item.at }]] : []))) } : {}),
    ...(Array.isArray(rawKits) ? { styleKits: rawKits.filter(isRecord).flatMap(kit => (
      typeof kit.id === "string" && kit.id && typeof kit.name === "string"
        ? [{ id: kit.id, name: kit.name.slice(0, 40), prompt: typeof kit.prompt === "string" ? kit.prompt.slice(0, 2000) : "", refs: Array.isArray(kit.refs) ? kit.refs.filter((ref): ref is string => typeof ref === "string").slice(0, 4) : [] }]
        : [])).slice(0, 20) } : {}),
    ...(typeof rawActiveKit === "string" ? { activeStyleKit: rawActiveKit } : {}),
  };
}

export function emptyNoteState(): NoteState {
  return { messages: [], assets: [], themeId: "default" };
}
