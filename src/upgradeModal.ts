import { Modal } from "obsidian";

// 两步确认：第一步看新版变化，第二步确认备份并启用。关窗或点「暂不升级」都等于暂不升级。
export class UpgradeModal extends Modal {
  private step: 1 | 2 | "later" = 1;
  private busy = false;
  private error = "";

  constructor(app: Modal["app"], private readonly version: string, private readonly accept: () => Promise<void>, private readonly onLater: () => void) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("wx-upgrade");
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
    if (this.step !== "later" && !this.busy) this.onLater();
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    if (this.step === 1) {
      this.setTitle(`WriteX 已更新到 ${this.version}，要启用吗？`);
      root.createEl("p", { text: "确认启用后，WriteX 会备份旧版数据，加载新版工作台。" });
      const list = root.createEl("ul");
      for (const line of [
        "排版工作室：按分类选择模板，查看当前文章的手机预览。",
        "复制微信格式，或连接公众号创建与更新草稿。",
        "保留本地选题、已发布文章统计与旧版记录。新版移除 AI 文字工具。",
      ]) list.createEl("li", { text: line });
      const actions = root.createDiv({ cls: "modal-button-container" });
      const next = actions.createEl("button", { cls: "mod-cta", text: "继续", attr: { type: "button" } });
      next.onclick = () => { this.step = 2; this.render(); };
      const later = actions.createEl("button", { text: "暂不升级", attr: { type: "button" } });
      later.onclick = () => this.later();
      return;
    }
    if (this.step === 2) {
      this.setTitle("确认备份与启用");
      root.createEl("p", { text: `启用 ${this.version} 前，WriteX 会将 data.json 备份到插件文件夹。` });
      root.createEl("p", { text: "备份文件名以 data.backup-before- 开头。需要回退时，请保留这份文件。" });
      if (this.error) root.createEl("p", { cls: "mod-warning", text: this.error });
      const actions = root.createDiv({ cls: "modal-button-container" });
      const confirm = actions.createEl("button", { cls: "mod-cta", text: this.busy ? "正在备份并启用…" : "确认启用", attr: { type: "button" } });
      confirm.disabled = this.busy;
      confirm.onclick = () => void this.confirm();
      const back = actions.createEl("button", { text: "返回", attr: { type: "button" } });
      back.disabled = this.busy;
      back.onclick = () => { this.step = 1; this.render(); };
      return;
    }
    this.setTitle("升级暂停");
    root.createEl("p", { text: "升级暂停，旧版数据保留。" });
    root.createEl("p", { text: "想启用：命令面板（⌘P）运行「WriteX：启用新版」，或点左侧的 WriteX 升级图标。" });
    root.createEl("p", { text: "如需回退，请保留 data.json 和备份文件，关闭 Obsidian，恢复升级前的插件文件。" });
    const actions = root.createDiv({ cls: "modal-button-container" });
    const close = actions.createEl("button", { text: "知道了", attr: { type: "button" } });
    close.onclick = () => this.close();
  }

  private later(): void {
    this.step = "later";
    this.onLater();
    this.render();
  }

  private async confirm(): Promise<void> {
    this.busy = true;
    this.error = "";
    this.render();
    try {
      await this.accept();
      this.step = "later"; // 已启用，关窗时不再触发“暂不升级”
      this.busy = false;
      this.close();
    } catch (error) {
      this.busy = false;
      this.error = `没有启用：${error instanceof Error ? error.message : String(error)}。请保留原有 data.json 和备份文件。`;
      this.render();
    }
  }
}
