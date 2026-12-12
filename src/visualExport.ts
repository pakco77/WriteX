import { createPhonePreview } from "./phonePreview";
import { App, Modal, Notice } from "obsidian";
import {
  CARD_FONT, cardPages, cardSvg, downloadName, videoDuration, type VisualMode, type VisualPage,
} from "./visualExportCards.ts";
import { getVideoFormat, pngBlob, playCards, svgBlob } from "./visualExportMedia.ts";

interface VisualOptions {
  title: string;
  markdown: string;
  accent: string;
  mode: VisualMode;
  path: string;
  insertPng: (path: string) => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function openVisualExport(app: App, options: VisualOptions): void {
  try {
    const pages = cardPages(options.markdown, options.title);
    if (!pages.length) {
      new Notice("请在笔记中加入正文段落。图片、代码块和素材区不参与文字卡排版。");
      return;
    }
    new VisualExportModal(app, options, pages).open();
  } catch (error) {
    new Notice(errorMessage(error));
  }
}

class VisualExportModal extends Modal {
  private index = 0;
  private seconds = 5;
  private previewUrl = "";
  private readonly selected: boolean[];
  private readonly video: boolean;
  private controller?: AbortController;

  constructor(app: App, private readonly options: VisualOptions, private readonly pages: VisualPage[]) {
    super(app);
    this.video = options.mode === "video";
    this.selected = pages.map(() => true);
  }

  override onOpen(): void {
    this.modalEl.addClass("wx-visual-modal");
    this.setTitle(this.video ? "文字卡短片" : "摘录分享卡");
    const format = this.video ? getVideoFormat() : undefined;
    const metric = document.createElement("canvas").getContext("2d");
    if (!metric) throw new Error("画布不可用，无法测量文字。");
    const measure = (text: string, size: number, bold: boolean) => {
      metric.font = `${bold ? 700 : 400} ${size}px ${CARD_FONT}`;
      return metric.measureText(text).width;
    };

    const main = this.contentEl.createDiv({ cls: "wx-visual-grid" });
    const stage = main.createDiv({ cls: "wx-visual-stage" });
    const device = stage.createDiv({ cls: "wx-visual-phone" });
    const viewport = createPhonePreview(device, "wx-visual-screen", this.video ? "短片预览" : "图卡预览");
    const image = viewport.createEl("img", { attr: { alt: "本页排版预览" } });
    const movie = viewport.createEl("canvas");
    movie.hidden = true;
    const nav = stage.createDiv({ cls: "wx-visual-row" });
    const back = nav.createEl("button", { text: "上一页" });
    const number = nav.createSpan();
    const next = nav.createEl("button", { text: "下一页" });

    const panel = main.createDiv({ cls: "wx-visual-panel" });
    const fields = panel.createEl("fieldset");
    const source = fields.createEl("label", { text: "从原稿选段" }).createEl("select");
    this.pages.forEach((_page, i) => source.createEl("option", { value: String(i) }));
    const included = this.video ? fields.createDiv({ cls: "wx-visual-row" }) : undefined;
    const check = included?.createEl("label", { cls: "wx-visual-check" });
    const include = check?.createEl("input", { type: "checkbox" });
    check?.createSpan({ text: "加入短片" });
    const all = included?.createEl("button", { text: "全选" });
    const none = included?.createEl("button", { text: "清空选页" });
    const heading = fields.createEl("label", { text: "卡片标题" }).createEl("input", { type: "text" });
    const body = fields.createEl("label", { text: "卡片正文" }).createEl("textarea", { attr: { rows: "5" } });
    const speed = this.video ? fields.createEl("label", { text: "每页停留" }).createEl("select") : null;
    if (speed) {
      for (const n of [3, 5, 8, 10, 15]) speed.createEl("option", { text: `${n} 秒`, value: String(n) });
      speed.value = String(this.seconds);
      speed.onchange = () => { this.seconds = Number(speed.value); update(); };
    }
    panel.createEl("p", {
      cls: "wx-visual-hint",
      text: this.video
        ? "按原文顺序制作静音短片，跳过图片、代码块和素材区。"
        : "导出当前页到附件目录。「插入正文」将 PNG 放在光标处。",
    });
    const summary = panel.createDiv({ cls: "wx-visual-summary" });
    const feedback = panel.createDiv({ cls: "wx-visual-feedback", attr: { role: "status" } });
    const actions = panel.createDiv({ cls: "wx-visual-row wx-visual-actions" });
    const cancel = actions.createEl("button", { text: "取消导出" });
    cancel.hidden = true;
    cancel.onclick = () => this.controller?.abort();
    const insert = this.video ? null : actions.createEl("button", { text: "插入正文" });
    const png = this.video ? null : actions.createEl("button", { text: "导出 PNG" });
    const preview = this.video ? actions.createEl("button", { text: "播放预览" }) : null;
    const primary = actions.createEl("button", {
      cls: "mod-cta",
      text: this.video ? (format ? `导出 ${format.extension.toUpperCase()}` : "视频编码不可用") : "导出 SVG",
    });

    const optionLabel = (i: number) => {
      const excerpt = Array.from(this.pages[i].body.trim().replace(/\s+/g, " ")).slice(0, 26).join("");
      source.options[i].text = `${this.video && this.selected[i] ? "✓ " : ""}${i + 1} · ${excerpt}`;
    };
    const render = (index: number, page: number, total: number) =>
      cardSvg(this.pages[index], this.options.mode, this.options.accent, page, total, measure);

    const update = () => {
      const chosen = this.selected.filter(Boolean).length;
      const includedHere = this.selected[this.index];
      if (include) include.checked = includedHere;
      number.setText(`${this.index + 1} / ${this.pages.length}`);
      back.disabled = this.index === 0;
      next.disabled = this.index === this.pages.length - 1;
      optionLabel(this.index);
      summary.setText(this.video
        ? `720 × 1280 · 选中 ${chosen} 页 · ${this.seconds * chosen} 秒` : "1080 × 1440 · 3:4");
      feedback.setText("");
      primary.disabled = true;
      if (preview) preview.disabled = true;
      if (png) png.disabled = true;
      if (insert) insert.disabled = true;
      this.clearPreview();
      image.hidden = true;
      try {
        const pos = this.video && includedHere
          ? this.selected.slice(0, this.index + 1).filter(Boolean).length : this.index + 1;
        const svg = render(this.index, pos, this.video && includedHere ? chosen : this.pages.length);
        this.previewUrl = URL.createObjectURL(svgBlob(svg));
        image.src = this.previewUrl;
        image.hidden = false;
        if (this.video) {
          videoDuration(chosen, this.seconds);
          if (preview) preview.disabled = false;
          if (!format) throw new Error("当前环境缺少视频编码支持，可改用 SVG 或 PNG。");
        }
        primary.disabled = false;
        if (png) png.disabled = false;
        if (insert) insert.disabled = false;
      } catch (error) {
        feedback.setText(errorMessage(error));
        // 排除页的文字错误不阻止其余选页导出。
        if (this.video && !includedHere && chosen) {
          try {
            videoDuration(chosen, this.seconds);
            if (preview) preview.disabled = false;
            primary.disabled = !format;
          } catch (durationError) { feedback.setText(errorMessage(durationError)); }
        }
      }
    };
    const show = (index: number) => {
      this.index = index;
      source.value = String(index);
      heading.value = this.pages[index].title;
      body.value = this.pages[index].body;
      update();
    };
    const toggleAll = (value: boolean) => {
      this.selected.fill(value);
      this.pages.forEach((_page, i) => optionLabel(i));
      update();
    };
    this.pages.forEach((_page, i) => optionLabel(i));
    show(0);
    back.onclick = () => show(this.index - 1);
    next.onclick = () => show(this.index + 1);
    source.onchange = () => show(Number(source.value));
    heading.oninput = () => { this.pages[this.index].title = heading.value; update(); };
    body.oninput = () => { this.pages[this.index].body = body.value; update(); };
    if (include) include.onchange = () => { this.selected[this.index] = include.checked; update(); };
    if (all) all.onclick = () => toggleAll(true);
    if (none) none.onclick = () => toggleAll(false);

    const run = async (mode: "png" | "svg" | "video" | "preview", embed = false) => {
      if (this.controller) return;
      const { signal } = this.controller = new AbortController();
      fields.disabled = true;
      nav.hidden = true;
      primary.hidden = true;
      if (png) png.hidden = true;
      if (insert) insert.hidden = true;
      const trying = mode === "preview";
      if (preview) preview.hidden = true;
      cancel.setText(trying ? "停止预览" : "取消导出");
      cancel.hidden = false;
      let status = "";
      try {
        let output: Blob, name: string;
        if (mode === "video" || trying) {
          if (!format && !trying) throw new Error("当前环境缺少视频编码支持。");
          const indices = this.selected.flatMap((use, i) => use ? [i] : []);
          const duration = videoDuration(indices.length, this.seconds);
          const slides = indices.map((i, n) => {
            try { return render(i, n + 1, indices.length); }
            catch (error) { show(i); throw new Error(`第 ${i + 1} 页：${errorMessage(error)}`); }
          });
          const progress = (elapsed: number) => feedback.setText(`${trying ? "预览" : "录制"} ${elapsed} / ${duration} 秒 · 请保持窗口在前台`);
          progress(0);
          movie.hidden = false;
          image.hidden = true;
          const video = await playCards(movie, slides, this.seconds, trying ? undefined : format, signal, progress);
          if (!video) return;
          output = video;
          name = downloadName(this.options.title, format!.extension);
        } else {
          const svg = render(this.index, this.index + 1, this.pages.length);
          output = mode === "svg" ? svgBlob(svg) : await pngBlob(svg, signal);
          name = downloadName(this.options.title, mode, this.index + 1);
        }
        signal.throwIfAborted();
        const path = await this.app.fileManager.getAvailablePathForAttachment(name, this.options.path);
        const bytes = await output.arrayBuffer();
        signal.throwIfAborted();
        cancel.hidden = true;
        const file = await this.app.vault.createBinary(path, bytes);
        status = `已保存：${file.path}`;
        if (embed && !signal.aborted) {
          try {
            await this.options.insertPng(file.path);
            new Notice(`图卡已插入正文：${file.path}`);
            this.close();
          } catch (error) {
            status += `。插入失败：${errorMessage(error)}`;
          }
        }
      } catch (error) {
        status = signal.aborted ? (trying ? "" : "已取消导出。") : errorMessage(error);
      } finally {
        this.controller = undefined;
        if (this.contentEl.isConnected) {
          movie.hidden = true;
          fields.disabled = false;
          nav.hidden = false;
          primary.hidden = false;
          if (preview) preview.hidden = false;
          if (png) png.hidden = false;
          if (insert) insert.hidden = false;
          cancel.hidden = true;
          update();
          feedback.setText(status);
        }
      }
    };
    if (preview) preview.onclick = () => void run("preview");
    if (insert) insert.onclick = () => void run("png", true);
    if (png) png.onclick = () => void run("png");
    primary.onclick = () => void run(this.options.mode);
  }

  private clearPreview(): void {
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    this.previewUrl = "";
  }

  override onClose(): void {
    this.controller?.abort();
    this.clearPreview();
    this.contentEl.empty();
  }
}
