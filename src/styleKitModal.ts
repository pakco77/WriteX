import { Modal, Notice, TFile } from "obsidian";
import type ObsidianAgentPlugin from "./main";
import { VaultImageSuggestModal } from "./sync";
import type { StyleKitRecord } from "./types";

// 风格包：一句固定画风提示词 + 最多 4 张参考图（推荐 2 张历史配图）。配图和封面经 Codex 生图时附上参考图。
export class StyleKitModal extends Modal {
  private kit: StyleKitRecord;

  constructor(private readonly plugin: ObsidianAgentPlugin, current: StyleKitRecord | undefined, private readonly onDone: () => void) {
    super(plugin.app);
    this.kit = current ? { ...current, refs: [...current.refs] } : { id: `kit-${Date.now().toString(36)}`, name: "", prompt: "", refs: [] };
  }

  onOpen(): void {
    this.setTitle("风格包");
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    const kits = this.plugin.data.styleKits ?? [];
    if (kits.length) {
      const switcher = root.createDiv({ cls: "wx-chips" });
      for (const item of kits) {
        const chip = switcher.createEl("button", { cls: `wx-chip${item.id === this.kit.id ? " is-on" : ""}`, text: item.name, attr: { type: "button" } });
        chip.onclick = () => { this.kit = { ...item, refs: [...item.refs] }; this.render(); };
      }
      const add = switcher.createEl("button", { cls: "wx-chip", text: "＋ 新建", attr: { type: "button" } });
      add.onclick = () => { this.kit = { id: `kit-${Date.now().toString(36)}`, name: "", prompt: "", refs: [] }; this.render(); };
    }
    const name = root.createEl("input", { cls: "wx-input", attr: { type: "text", placeholder: "名字，例如：手绘留白", maxlength: "40", "aria-label": "风格包名字" } });
    name.value = this.kit.name;
    name.oninput = () => { this.kit.name = name.value; };
    const prompt = root.createEl("textarea", { cls: "wx-answer", attr: { rows: "4", placeholder: "风格提示词，例如：黑白线描，大面积留白，一个主体，柔和灰调，不出现文字", "aria-label": "风格提示词" } });
    prompt.value = this.kit.prompt;
    prompt.oninput = () => { this.kit.prompt = prompt.value; };
    const refs = root.createDiv({ cls: "wx-kit-refs" });
    for (const [index, ref] of this.kit.refs.entries()) {
      const file = this.app.vault.getAbstractFileByPath(ref);
      const cell = refs.createDiv({ cls: "wx-kit-ref" });
      if (file instanceof TFile) cell.createEl("img", { attr: { src: this.app.vault.getResourcePath(file), alt: ref } });
      else cell.createDiv({ cls: "wx-faint", text: "找不到" });
      const remove = cell.createEl("button", { cls: "wx-x", text: "×", attr: { type: "button", "aria-label": "移除这张参考图" } });
      remove.onclick = () => { this.kit.refs.splice(index, 1); this.render(); };
    }
    if (this.kit.refs.length < 4) {
      const add = refs.createEl("button", { cls: "wx-kit-add", text: "＋ 参考图", attr: { type: "button" } });
      add.onclick = () => new VaultImageSuggestModal(this.plugin, file => { this.kit.refs.push(file.path); this.render(); }, "选一张你以前的配图作为风格参考…").open();
    }
    root.createDiv({ cls: "wx-faint", text: "推荐 2 张你以前满意的配图。参考图只用来学画风、配色和留白，不会照搬内容；只有 Codex 路线会附上参考图。" });
    const actions = root.createDiv({ cls: "wx-actions" });
    const save = actions.createEl("button", { cls: "mod-cta", text: "保存并使用", attr: { type: "button" } });
    save.onclick = () => void this.save();
    if (kits.some(item => item.id === this.kit.id)) {
      const remove = actions.createEl("button", { text: "删除这个风格包", attr: { type: "button" } });
      remove.onclick = () => void this.remove();
    }
  }

  private async save(): Promise<void> {
    if (!this.kit.name.trim()) { new Notice("给风格包起个名字"); return; }
    const kit = { ...this.kit, name: this.kit.name.trim(), prompt: this.kit.prompt.trim() };
    const kits = this.plugin.data.styleKits ?? [];
    this.plugin.data.styleKits = kits.some(item => item.id === kit.id) ? kits.map(item => item.id === kit.id ? kit : item) : [...kits, kit];
    this.plugin.data.activeStyleKit = kit.id;
    await this.plugin.persist();
    this.onDone();
    this.close();
  }

  private async remove(): Promise<void> {
    this.plugin.data.styleKits = (this.plugin.data.styleKits ?? []).filter(item => item.id !== this.kit.id);
    if (this.plugin.data.activeStyleKit === this.kit.id) this.plugin.data.activeStyleKit = undefined;
    await this.plugin.persist();
    this.onDone();
    this.close();
  }
}
