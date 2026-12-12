import type { Range } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import type ObsidianAgentPlugin from "./main";
import { decorationSpecs, splitMaterialBlock } from "./articleFlow";

class EmotionLabel extends WidgetType {
  constructor(private readonly text: string, private readonly tone: string) { super(); }
  override eq(other: EmotionLabel): boolean { return other.text === this.text && other.tone === this.tone; }
  toDOM(): HTMLElement {
    const label = document.createElement("span");
    label.className = `wx-emo-label is-${this.tone}`;
    label.textContent = this.text;
    return label;
  }
  override ignoreEvent(): boolean { return true; }
}

class LandTag extends WidgetType {
  constructor(private readonly stale: boolean) { super(); }
  override eq(other: LandTag): boolean { return other.stale === this.stale; }
  toDOM(): HTMLElement {
    const tag = document.createElement("span");
    tag.className = `wx-land-tag${this.stale ? " is-stale" : ""}`;
    tag.textContent = this.stale ? "◆ 命题改了，检查这句" : "◆ 命题";
    tag.title = this.stale ? "核心命题在检查之后改过，这句可能需要跟着改" : "这句在直接表达核心命题";
    return tag;
  }
  override ignoreEvent(): boolean { return true; }
}

// 正文里的情绪色条与命题落点：只读装饰，不改动笔记内容；数据来自最近一次「检查」。
export function articleDecorations(plugin: ObsidianAgentPlugin) {
  const build = (view: EditorView): DecorationSet => {
    const path = view.state.field(editorInfoField, false)?.file?.path;
    const article = path ? plugin.data.notes[path]?.article : undefined;
    const settings = plugin.agentSettings;
    if (!article?.check || !article.sections.length || (!settings.showEmotionBand && !settings.showThesisLands)) return Decoration.none;
    const split = splitMaterialBlock(view.state.doc.toString());
    if (!split.anchored) return Decoration.none; // 素材区块不在末尾时位置会错，宁可不画
    const specs = decorationSpecs(split.body, article, { emotion: settings.showEmotionBand, lands: settings.showThesisLands });
    const ranges: Array<Range<Decoration>> = [];
    for (const item of specs.lines) {
      if (item.line + 1 > view.state.doc.lines) continue;
      ranges.push(Decoration.line({ class: `wx-band is-${item.tone}` }).range(view.state.doc.line(item.line + 1).from));
    }
    for (const label of specs.labels) ranges.push(Decoration.widget({ widget: new EmotionLabel(label.text, label.tone), side: 1 }).range(label.offset));
    for (const land of specs.lands) {
      ranges.push(Decoration.mark({ class: `wx-land${land.stale ? " is-stale" : ""}` }).range(land.from, land.to));
      ranges.push(Decoration.widget({ widget: new LandTag(land.stale), side: 1 }).range(land.to));
    }
    return Decoration.set(ranges, true);
  };
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.transactions.some(transaction => transaction.reconfigured)) this.decorations = build(update.view);
    }
  }, { decorations: value => value.decorations });
}
