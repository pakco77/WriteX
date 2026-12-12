import { prepareBlockStyles } from "./blockStyle.ts";
import { planBodyFormatting, type BodyFormattingPlan } from "./proseFormatting.ts";
import { inferArticleLayout, type ArticleLayoutOptions } from "./articleLayout.ts";
import { createHash } from "node:crypto";
import { BUILTIN_THEMES } from "./themeBuiltins.ts";
import type { ThemeCatalogEntry } from "./themeCatalog.ts";
import { ThemeInstaller, type ThemeInstallTask } from "./themeInstaller.ts";
import { extractThemeFrontmatter, parseThemeMarkdown, type ThemeMarkdownNode } from "./themeMarkdown.ts";
import {
  renderParsedTheme,
  resolveThemePalette,
  type ThemeRenderResult,
} from "./themeRenderer.ts";
import type { ThemePalette, WriteXThemePackage } from "./themeSchema.ts";
import {
  ThemeStore,
  type InstallMetadata,
  type InstalledThemeRecord,
} from "./themeStore.ts";

export type ThemeAvailabilityStatus =
  | "builtin" | "installed" | "available" | "update"
  | "installing" | "waiting" | "failed";

export interface ThemeListItem extends ThemeCatalogEntry {
  status: ThemeAvailabilityStatus;
  installedVersion?: string;
  sourceType?: InstalledThemeRecord["sourceType"] | "builtin";
  error?: string;
  task?: ThemeInstallTask;
}

export interface ThemeServiceRenderResult extends ThemeRenderResult {
  themeName: string;
  themeHash: string;
  layoutSignature: string;
}

export interface ThemeServiceOptions {
  store: ThemeStore;
  installer: ThemeInstaller;
  catalog: readonly ThemeCatalogEntry[];
  parseMarkdown?: (markdown: string) => ThemeMarkdownNode[];
  palettePreferences?: {
    get(themeId: string): string | undefined;
    set(themeId: string, paletteId: string | null): void;
  };
}

interface LoadedTheme {
  theme: WriteXThemePackage;
  hash: string;
  record?: InstalledThemeRecord;
}

export class ThemeUnavailableError extends Error {
  readonly themeId: string;

  constructor(themeId: string, detail?: string) {
    super(`排版 ${themeId} 不可用${detail ? `：${detail}` : ""}`);
    this.name = "ThemeUnavailableError";
    this.themeId = themeId;
  }
}

function hashBytes(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
  }
  return 0;
}

export class ThemeService {
  private readonly store: ThemeStore;
  private readonly installer: ThemeInstaller;
  private readonly catalog: readonly ThemeCatalogEntry[];
  private readonly catalogById: Map<string, ThemeCatalogEntry>;
  private readonly parseMarkdown: (markdown: string) => ThemeMarkdownNode[];
  private readonly palettePreferences?: ThemeServiceOptions["palettePreferences"];
  private readonly loaded = new Map<string, LoadedTheme>();
  private readonly unavailable = new Map<string, string>();
  private lastBodyPlan?: { source: string; plan: BodyFormattingPlan };
  private readonly parseCache = new Map<string, { raw: ThemeMarkdownNode[]; inferred?: { title: string; nodes: ThemeMarkdownNode[] } }>();
  private readonly listeners = new Set<() => void>();
  private readonly starterAttempts = new Set<string>();

  constructor(options: ThemeServiceOptions) {
    this.store = options.store;
    this.installer = options.installer;
    this.catalog = options.catalog;
    this.catalogById = new Map(options.catalog.map(entry => [entry.id, entry]));
    this.parseMarkdown = options.parseMarkdown ?? parseThemeMarkdown;
    this.palettePreferences = options.palettePreferences;
    this.installer.subscribe(() => this.notify());
  }

  async initialize(): Promise<void> {
    await this.store.initialize();
    this.loaded.clear();
    this.unavailable.clear();
    for (const id of Object.keys(BUILTIN_THEMES)) this.restoreBuiltin(id);
    for (const record of this.store.list()) await this.refreshRecord(record.id);
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  listThemes(): ThemeListItem[] {
    const items: ThemeListItem[] = [];
    const seen = new Set<string>();
    for (const entry of this.catalog) {
      seen.add(entry.id);
      items.push(this.catalogItem(entry));
    }
    for (const record of this.store.list()) {
      if (seen.has(record.id)) continue;
      const loaded = this.loaded.get(record.id);
      items.push({
        id: record.id,
        name: loaded?.theme.manifest.name ?? record.id,
        version: record.version,
        delivery: "download",
        defaultInstalled: false,
        author: record.author,
        license: record.license,
        sourceUrl: record.sourceUrl,
        minWriteXVersion: loaded?.theme.manifest.minWriteXVersion ?? "0.4.0",
        status: this.unavailable.has(record.id) ? "failed" : "installed",
        installedVersion: record.version,
        sourceType: record.sourceType,
        error: this.unavailable.get(record.id),
      });
    }
    return items;
  }

  getTheme(id: string, paletteId?: string): WriteXThemePackage {
    const loaded = this.loaded.get(id);
    if (loaded) return resolveThemePalette(loaded.theme, paletteId ?? this.palettePreferences?.get(id));
    throw new ThemeUnavailableError(id, this.unavailable.get(id));
  }

  listPalettes(id: string): ThemePalette[] {
    const loaded = this.loaded.get(id);
    if (!loaded) return [];
    const palettes = loaded.theme.palettes;
    return palettes ? [...palettes] : [];
  }

  getPaletteId(id: string): string | undefined {
    const preference = this.palettePreferences?.get(id);
    if (!preference) return undefined;
    const loaded = this.loaded.get(id);
    if (!loaded?.theme.palettes?.some(palette => palette.id === preference)) return undefined;
    return preference;
  }

  setPalette(id: string, paletteId: string | null): void {
    if (paletteId) {
      const loaded = this.loaded.get(id);
      if (!loaded?.theme.palettes?.some(palette => palette.id === paletteId)) {
        throw new ThemeUnavailableError(id, `色板 ${paletteId} 不存在`);
      }
    }
    this.palettePreferences?.set(id, paletteId);
    this.notify();
  }

  bodyFormatting(source: string): BodyFormattingPlan {
    if (this.lastBodyPlan?.source !== source) this.lastBodyPlan = { source, plan: planBodyFormatting(source) };
    return this.lastBodyPlan.plan;
  }

  render(
    markdown: string,
    id: string,
    resolveImage?: (source: string) => string,
    layout?: ArticleLayoutOptions,
  ): ThemeServiceRenderResult {
    const loaded = this.loaded.get(id);
    if (!loaded) throw new ThemeUnavailableError(id, this.unavailable.get(id));
    const paletteId = layout?.paletteId ?? this.palettePreferences?.get(id);
    const theme = resolveThemePalette(loaded.theme, paletteId);
    const contentHash = hashBytes(markdown);
    let entry = this.parseCache.get(contentHash);
    if (!entry) entry = { raw: this.parseMarkdown(markdown) };
    this.parseCache.delete(contentHash);
    this.parseCache.set(contentHash, entry);
    if (this.parseCache.size > 20) this.parseCache.delete(this.parseCache.keys().next().value as string);
    const frontmatter = extractThemeFrontmatter(markdown);
    let nodes = entry.raw;
    if (layout?.mode === "auto") {
      const title = frontmatter.title || layout.title;
      if (entry.inferred?.title !== title) {
        const plan = this.bodyFormatting(markdown);
        const formatted = plan.edits.length ? this.parseMarkdown(plan.markdown) : entry.raw;
        entry.inferred = { title, nodes: inferArticleLayout(formatted, layout.title, frontmatter.title) };
      }
      nodes = entry.inferred.nodes;
    }
    const { nodes: styled, targets, layoutSignature } = prepareBlockStyles(nodes, hashBytes, {
      blockStyles: layout?.blockStyles,
      interactive: layout?.interactive,
      paletteId: theme === loaded.theme ? undefined : paletteId,
    });
    const result = renderParsedTheme(styled, theme, resolveImage, frontmatter, layout?.mode === "auto", targets, layout?.interactive);
    return {
      ...result,
      layoutSignature,
      themeName: theme.manifest.name,
      themeHash: loaded.hash,
    };
  }

  async install(id: string): Promise<void> {
    await this.installer.install(id);
    await this.refreshRecord(id);
    this.notify();
  }

  cancelInstall(id: string): void {
    this.installer.cancel(id);
  }

  async import(bytes: Uint8Array, metadata: InstallMetadata = { sourceType: "import" }): Promise<InstalledThemeRecord> {
    const record = await this.store.install(bytes, metadata);
    await this.refreshRecord(record.id);
    this.notify();
    return record;
  }

  async export(id: string): Promise<{ fileName: string; bytes: Uint8Array }> {
    if (this.store.list().some(record => record.id === id)) return this.store.export(id);
    const builtin = BUILTIN_THEMES[id as keyof typeof BUILTIN_THEMES];
    if (builtin) {
      return {
        fileName: `${id}-${builtin.manifest.version}.writex-theme.json`,
        bytes: new TextEncoder().encode(`${JSON.stringify(builtin, null, 2)}\n`),
      };
    }
    return this.store.export(id);
  }

  async duplicate(id: string, newId: string, newName: string): Promise<void> {
    const record = await this.store.duplicate(id, newId, newName);
    await this.refreshRecord(record.id);
    this.notify();
  }

  async rename(id: string, newId: string, newName: string): Promise<void> {
    const record = await this.store.rename(id, newId, newName);
    this.restoreBuiltin(id);
    await this.refreshRecord(record.id);
    this.notify();
  }

  async delete(id: string): Promise<void> {
    await this.store.delete(id);
    this.restoreBuiltin(id);
    this.notify();
  }

  private restoreBuiltin(id: string): void {
    this.unavailable.delete(id);
    const theme = Object.hasOwn(BUILTIN_THEMES, id) && BUILTIN_THEMES[id];
    if (theme) this.loaded.set(id, { theme, hash: hashBytes(JSON.stringify(theme)) });
    else this.loaded.delete(id);
  }

  bootstrapStarterThemes(): void {
    for (const entry of this.catalog) {
      if (entry.delivery !== "download" || !entry.defaultInstalled || this.loaded.has(entry.id) || this.starterAttempts.has(entry.id)) continue;
      this.starterAttempts.add(entry.id);
      void this.install(entry.id).catch(() => this.notify());
    }
  }

  private catalogItem(entry: ThemeCatalogEntry): ThemeListItem {
    const loaded = this.loaded.get(entry.id);
    // 升级前导入的同 ID 主题属于用户；标题、作者、版本、失败状态跟随本地记录。
    const record = loaded?.record ?? (this.unavailable.has(entry.id) ? this.store.list().find(r => r.id === entry.id) : undefined);
    if (record && entry.delivery === "builtin") {
      return {
        ...entry,
        name: loaded?.theme.manifest.name ?? record.id,
        author: record.author,
        version: record.version,
        license: record.license,
        sourceUrl: record.sourceUrl,
        minWriteXVersion: loaded?.theme.manifest.minWriteXVersion ?? entry.minWriteXVersion,
        installedVersion: record.version,
        sourceType: record.sourceType,
        status: loaded ? "installed" : "failed",
        error: this.unavailable.get(record.id),
      };
    }
    const task = this.installer.getTask(entry.id);
    let status: ThemeAvailabilityStatus;
    if (entry.delivery === "builtin") status = "builtin";
    else if (task && ["checking", "downloading", "verifying", "installing"].includes(task.stage)) status = "installing";
    else if (loaded) status = record && compareVersions(entry.version, record.version) > 0 ? "update" : "installed";
    else if (task?.stage === "failed") status = entry.defaultInstalled ? "waiting" : "failed";
    else status = "available";
    return {
      ...entry,
      status,
      installedVersion: record?.version,
      sourceType: entry.delivery === "builtin" ? "builtin" : record?.sourceType,
      error: this.unavailable.get(entry.id) ?? task?.error
        ?? (entry.delivery === "download" && !entry.downloadUrl ? "发行包尚未配置" : undefined),
      task,
    };
  }

  private async refreshRecord(id: string): Promise<void> {
    const record = this.store.list().find(item => item.id === id);
    if (!record) return;
    try {
      const theme = await this.store.load(id);
      if (!theme) throw new Error("主题文件不存在");
      this.loaded.set(id, { theme, hash: record.sha256, record });
      this.unavailable.delete(id);
    } catch (error) {
      this.loaded.delete(id);
      this.unavailable.set(id, error instanceof Error ? error.message : String(error));
    }
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
