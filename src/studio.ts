import { createPhonePreview } from "./phonePreview";
import { Modal, Notice, sanitizeHTMLToDom, setIcon } from "obsidian";
import type ObsidianAgentPlugin from "./main";
import { layoutForNote, type ArticleLayoutMode } from "./articleLayout";
import type { BlockStyle } from "./blockStyle";
import { extractThemeFrontmatter } from "./themeMarkdown";
import { articleCheck, hasDraftRoute, shortSample, themeGroups, updatePresets, type LayoutPreset } from "./studioModel";
import { openVisualExport } from "./visualExport";

interface StudioHost {
  markdown(): string;
  stale(): boolean;
  busy(): boolean;
  progress(): string;
  copy(): void;
  cancel(): void;
  sync(): void;
  refresh(): void;
  manage(): void;
  image(source: string): string;
  layout(id: string, mode?: ArticleLayoutMode, palette?: string): Promise<void>;
  tools(tab: "gallery" | "cover"): void;
  close(): void;
}

const blockOptions: Array<[BlockStyle | "", string, string]> = [
  ["", "跟随模板", "undo-2"], ["plain", "正文", "align-left"], ["heading", "小标题", "heading-2"],
  ["focus", "重点", "bold"], ["quote", "引用", "quote"], ["tip", "提示", "lightbulb"],
];
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const ready = (status: string) => ["installed", "builtin", "update"].includes(status);

function button(parent: HTMLElement, label: string, fn: () => void, icon = "", cls = "") {
  const b = parent.createEl("button", { cls, attr: { type: "button" } });
  if (icon) setIcon(b.createSpan({ cls: "wxs-icon" }), icon);
  b.createSpan({ text: label });
  b.onclick = fn;
  return b;
}

export class Studio extends Modal {
  private group = "";
  private key = "";
  private article?: HTMLElement;
  private inspector?: HTMLElement;
  private busy = false;
  private formOpen = false;
  private draft = "";
  private removeName = "";
  private closed = false;
  private thumbnails = new Map<string, string>();
  private lastSample = "";
  private readonly plugin: ObsidianAgentPlugin;
  private readonly path: string;
  private readonly host: StudioHost;

  constructor(plugin: ObsidianAgentPlugin, path: string, host: StudioHost) {
    super(plugin.app);
    this.plugin = plugin;
    this.path = path;
    this.host = host;
  }

  override onOpen() {
    this.modalEl.addClass("wxs-modal");
    this.modalEl.setAttribute("aria-label", "WriteX 排版工作室");
    this.contentEl.addClass("wxs");
    this.refresh();
  }

  override onClose() {
    this.closed = true;
    this.host.close();
    this.contentEl.empty();
  }

  private get state() { return this.plugin.getNoteState(this.path); }
  private get theme() { return this.state.themeId ?? "default"; }
  private get mode() { return this.state.articleLayout ?? "source"; }
  private get palette() { return this.state.layoutPalette ?? this.plugin.themeService.getPaletteId(this.theme) ?? ""; }
  private get title() {
    const md = this.host.markdown();
    return extractThemeFrontmatter(md).title || md.match(/^#\s+(.+)$/m)?.[1] || this.path.split("/").pop()!.replace(/\.md$/i,"");
  }

  refresh() {
    if (this.closed) return;
    const root = this.contentEl;
    const offset = (selector: string) => root.querySelector(selector)?.scrollTop ?? 0;
    const left = offset(".wxs-left"), right = offset(".wxs-right"), top = this.article?.scrollTop ?? 0;
    const gridTop = offset(".wxs-grid");
    const oldFocus = this.article?.querySelector(".is-picked")?.getBoundingClientRect().top;
    root.empty();
    const header = root.createDiv({ cls: "wxs-header" });
    header.createSpan({ cls: "wxs-logo", text: "WriteX" });
    header.createSpan({ cls: "wxs-title", text: this.title });
    const service = this.plugin.themeService, state = this.state;
    const md = this.host.markdown(), check = articleCheck(md, s => Boolean(this.app.metadataCache.getFirstLinkpathDest(s,this.path)));
    const frozen = this.host.busy() || this.busy;
    const connected = hasDraftRoute(this.plugin.agentSettings);
    const actions = header.createDiv({ cls: "wxs-actions" });
    const copy = button(actions, "复制微信格式", this.host.copy, "", connected ? "" : "mod-cta");
    const sync = connected ? button(actions, "存入草稿箱", this.host.sync, "", "mod-cta") :
      button(actions, "连接公众号", () => { this.close(); this.plugin.openSettings(); });
    const exit = button(header, "返回", () => this.close(), "x", "wxs-exit");
    exit.setAttribute("aria-label", "返回");
    exit.title = "返回侧栏";
    const main = root.createDiv({ cls: "wxs-grid" });
    const nav = main.createDiv({ cls: "wxs-left" });
    const center = main.createDiv({ cls: "wxs-center" });
    const tools = main.createDiv({ cls: "wxs-right" });
    const all = service.listThemes();
    const active = all.find(t=>t.id===this.theme);
    const palettes = active && ready(active.status) ? service.listPalettes(this.theme) : [];
    const groups = themeGroups(all);
    const currentGroup = groups.find(g=>g.items.some(t=>t.id===this.theme));
    const group = groups.find(g=>g.label===this.group) ?? currentGroup ?? groups[0];
    const type = nav.createEl("label", { cls: "wxs-type" });
    type.createSpan({ text: "文章类型" });
    const selector = type.createEl("select", { attr: { "aria-label": "文章类型" } });
    for (const g of groups) selector.createEl("option", { value: g.label, text: g.label });
    selector.value = group.label;
    selector.disabled = frozen;
    selector.onchange = () => {
      this.group = selector.value;
      this.refresh();
      this.contentEl.querySelector(".wxs-left")?.scrollTo(0,0);
      this.contentEl.querySelector<HTMLSelectElement>(".wxs-type select")?.focus({ preventScroll: true });
    };
    const sub = nav.createDiv({ cls: "wxs-row" });
    sub.createEl("h3", { text: "视觉模板" });
    const manage = button(sub, "管理模板", this.host.manage, "", "wxs-link");
    manage.disabled = frozen;
    const cards = nav.createDiv({cls:"wxs-cards"});
    const sample = shortSample(md,this.title);
    if (sample !== this.lastSample) { this.thumbnails.clear(); this.lastSample=sample; }
    for (const item of group.items) {
      const selected = this.theme===item.id;
      const card = cards.createEl("button",{cls:"wxs-choice",attr:{type:"button","aria-pressed":String(selected),"aria-label":item.name}});
      const thumb = card.createDiv({cls:"wxs-thumb",attr:{"aria-hidden":"true"}});
      if (ready(item.status)) {
        try {
          const palette = selected ? this.palette : service.getPaletteId(item.id);
          const id = [item.id,item.version,palette].join(":");
          let html = this.thumbnails.get(id);
          if (!html) {
            html = service.render(sample,item.id,()=>"",{mode:"source",title:this.title,paletteId:palette}).html;
            this.thumbnails.set(id,html);
          }
          createPhonePreview(thumb, "wxs-miniature", "").appendChild(sanitizeHTMLToDom(html));
          card.title = service.getTheme(item.id).manifest.description;
        } catch (error) { thumb.setText(message(error)); }
      } else {
        setIcon(thumb.createSpan(), item.status === "installing" ? "loader" : "download");
      }
      const label = card.createDiv({ cls: "wxs-choice-label" });
      label.createSpan({ text: item.name.replace(/^NeuraPress · /,"") });
      if (!ready(item.status)) {
        const action = item.status === "installing" ? "下载中" : item.status === "available" ? "下载模板" : "重试下载";
        label.createEl("small", { text: action });
        card.setAttribute("aria-label", action + "：" + item.name);
      }
      if (selected) setIcon(card.createSpan({ cls: "wxs-tick" }), "check");
      card.disabled = frozen || item.status==="installing";
      card.onclick = () => void this.host.layout(item.id);
    }
    const centerHead = center.createDiv({ cls:"wxs-center-head" });
    const segments = centerHead.createDiv({cls:"wxs-segments"});
    for (const [value,label] of [["source","原稿格式"], ["auto","按模板排版"]] as const) {
      const b=button(segments,label,()=>void this.host.layout(this.theme,value));
      b.setAttribute("aria-pressed",String(this.mode===value));
      b.disabled=frozen;
      b.title=value==="source" ? "保留手动段落样式，关闭自动分段与强调" : "本地识别标题、步骤和对比数值";
    }
    if (this.host.stale()) button(centerHead,"正文有改动 · 刷新",this.host.refresh,"refresh-cw").disabled=frozen;
    const stage = center.createDiv({cls:"wxs-stage"});
    const article = this.article = createPhonePreview(stage, "wxs-article", "手机预览 · " + (active?.name ?? this.theme));
    let valid = false;
    try {
      const result = service.render(md, this.theme, this.host.image, { ...layoutForNote(state,this.path), interactive:true });
      article.appendChild(sanitizeHTMLToDom(result.html));
      const targets = Array.from(article.querySelectorAll<HTMLElement>(".wx-paragraph-target"));
      if (!targets.some(el=>el.dataset.wxBlock===this.key) && !result.blockKeys?.includes(this.key)) this.key="";
      targets.forEach((el,i)=>{
        const key = el.getAttribute("data-wx-block") || (targets.length===result.blockKeys?.length && result.blockKeys[i]);
        if (!key) return;
        el.dataset.wxBlock=key;
        el.tabIndex=0;
        el.setAttribute("role","button");
        el.setAttribute("aria-label", "设置段落格式：" + el.textContent?.trim().slice(0,28));
        el.toggleClass("is-picked",key===this.key);
        el.setAttribute("aria-pressed", String(key === this.key));
        const pick = () => {
          this.key = this.key === key ? "" : key;
          for (const other of targets) {
            const picked = Boolean(this.key) && other === el;
            other.toggleClass("is-picked", picked);
            other.setAttribute("aria-pressed", String(picked));
          }
          this.renderInspector();
          if (this.key) this.inspector?.scrollIntoView({ block: "nearest" });
        };
        el.onclick = event=>{event.preventDefault(); pick();};
        el.onkeydown = e=>{ if (e.key==="Enter" || e.key===" ") {e.preventDefault();pick();} };
      });
      valid = Boolean(check.chars || check.imageCount);
      if (!valid) article.createEl("p",{text:"笔记没有可排版的正文。"});
    } catch (error) {
      article.createEl("p",{text:"排版失败：" + message(error)});
    }
    article.scrollTop=top;
    const focus = article.querySelector(".is-picked");
    if (focus && oldFocus !== undefined) {
      // Selection is measured in screen pixels; scrollTop uses the phone's layout pixels.
      const scale = article.getBoundingClientRect().height / article.offsetHeight;
      if (scale > 0) article.scrollTop += (focus.getBoundingClientRect().top - oldFocus) / scale;
    }
    copy.disabled = !valid || frozen || this.host.stale();
    sync.disabled = frozen || (connected && copy.disabled);
    const bottom=center.createDiv({cls:"wxs-summary",attr:{"aria-live":"polite"}});
    if (this.host.busy()) {
      bottom.createSpan({ text: this.host.progress() });
      button(bottom, "取消", this.host.cancel);
    } else {
      const counts = [check.chars + " 字"];
      if (check.imageCount) counts.push(check.imageCount + " 张图片");
      if (check.chars) counts.push("约 " + Math.ceil(check.chars / 400) + " 分钟");
      if (group !== currentGroup) counts.unshift(active?.name ?? this.theme);
      bottom.createSpan({ text: counts.join("　·　") });
    }
    const section = (title:string) => {
      const s = tools.createDiv({cls:"wxs-section"});
      s.createEl("h3",{text:title});
      return s;
    };
    const brand = tools.createDiv({ cls: "wxs-section" });
    const brandHeading = brand.createDiv({ cls: "wxs-row" });
    brandHeading.createEl("h3", { text: "品牌排版" });
    const toggleSave = button(brandHeading, this.formOpen ? "取消" : "保存方案", () => {
      this.formOpen = !this.formOpen;
      this.removeName = "";
      this.refresh();
      this.contentEl.querySelector<HTMLInputElement>(".wxs-save input")?.focus();
    }, "", "wxs-link");
    toggleSave.disabled = frozen || !valid;
    toggleSave.setAttribute("aria-expanded", String(this.formOpen));
    const presets = this.plugin.data.layoutPresets ?? [];
    if (presets.length) {
      const presetRow = brand.createDiv({ cls: "wxs-row" });
      const select = presetRow.createEl("select",{attr:{"aria-label":"应用品牌方案"}});
      select.createEl("option",{text:"选择品牌方案",value:""});
      for (const p of presets) select.createEl("option",{text:p.name,value:p.name});
      const current = presets.find(p=>p.themeId===this.theme&&p.paletteId===this.palette&&p.mode===this.mode);
      select.value=current?.name ?? "";
      select.disabled=frozen;
      select.onchange=()=>{
        const choice=presets.find(p=>p.name===select.value);
        if (!choice) {select.value=current?.name??"";return;}
        if (!all.some(t=>t.id===choice.themeId && ready(t.status))) {
          new Notice("此方案的模板未安装，请在「管理模板」中恢复。");select.value=current?.name??"";return;
        }
        this.group="";
        void this.host.layout(choice.themeId,choice.mode,choice.paletteId);
      };
      if (current) {
        const remove=button(presetRow,"删除",()=>{this.formOpen=false;this.removeName=current.name;this.refresh();},"trash-2","wxs-exit");
        remove.title = "删除此方案";
        remove.setAttribute("aria-label", remove.title);
        remove.disabled=frozen;
      }
    }
    if (!presets.length && !this.formOpen && !palettes.length) {
      brand.createEl("small", { text: "保存模板与配色，供其他文章使用。" });
    }
    if (this.removeName) {
      const line=brand.createDiv({cls:"wxs-row wxs-confirm"});
      line.createSpan({text:`删除「${this.removeName}」？`});
      button(line,"取消",()=>{this.removeName="";this.refresh();},"","wxs-link");
      button(line,"删除方案",()=>void this.storePreset(this.removeName),"","wxs-link").disabled=frozen;
    }
    if (this.formOpen) {
      const save=brand.createEl("form",{cls:"wxs-save"});
      const input=save.createEl("input",{type:"text",placeholder:"方案名称",value:this.draft,attr:{maxlength:"30","aria-label":"方案名称"}});
      input.oninput=()=>this.draft=input.value;
      const submit=save.createEl("button",{text:"保存",attr:{type:"submit"}});
      submit.disabled=frozen || !valid;
      save.onsubmit=e=>{
        e.preventDefault();
        if(!submit.disabled) void this.storePreset({name:this.draft,themeId:this.theme,paletteId:this.palette,mode:this.mode});
      };
      brand.createEl("small",{text:"保存模板、色板和排版模式，供其他文章使用。"});
    }
    if (palettes.length) {
      const colors=brand.createDiv({cls:"wxs-colors"});
      colors.createSpan({text:"配色"});
      for(const p of [{id:"",name:"原色"}, ...palettes]) {
        const tokens=service.getTheme(this.theme,p.id).tokens;
        const b=colors.createEl("button",{attr:{type:"button",title:p.name,"aria-label":p.name,"aria-pressed":String(this.palette===p.id)}});
        b.style.setProperty("--swatch",tokens.accent??tokens.anchor??tokens.ink??"#777");
        b.disabled=frozen;
        b.onclick=()=>void this.host.layout(this.theme,this.mode,p.id);
      }
    }
    this.inspector=tools.createDiv({cls:"wxs-section wxs-inspector",attr:{"aria-live":"polite"}});
    this.renderInspector();
    const media=section("图文工具");
    const mediaRow=media.createDiv({cls:"wxs-media"});
    for (const [mode,label,icon] of [["svg","SVG 图卡","image"],["video","转视频","film"]] as const) {
      button(mediaRow,label,()=>{
        const tokens=service.getTheme(this.theme,this.palette).tokens;
        openVisualExport(this.app, {
          title:this.title, markdown:md, path:this.path, mode,
          accent:tokens.accent??tokens.anchor??tokens.ink??"#22735a",
          insertPng: async filePath => {
            const view = this.plugin.findMarkdownView(this.path);
            if (this.closed || !view || view.getMode() !== "source" || view.editor.getValue() !== md) {
              throw new Error("请在编辑模式中打开原稿，刷新后再试。");
            }
            await this.plugin.insertImagePath(this.path,filePath);
            this.host.refresh();
          },
        });
      },icon).disabled=!valid || this.host.stale() || frozen;
    }
    for (const [tab,label] of [["cover","设置封面"],["gallery","图片集"]] as const) {
      button(mediaRow,label,()=>{this.close();this.host.tools(tab);},tab==="cover" ? "book-image" : "images").disabled=frozen;
    }
    const issues = [...check.missing,...check.remote];
    if (issues.length || check.links) {
      const review = section("发稿检查");
      if (issues.length) {
        const status = review.createDiv({ cls: "wxs-check is-warn" });
        setIcon(status.createSpan(), "alert-circle");
        status.createSpan({ text: String(issues.length) + " 个图片引用待处理" });
      }
      for(const src of issues) {
        const locate=button(review, (check.missing.includes(src)?"缺图 · ":"外部图 · ")+src.slice(0,60),()=>{
          const at = md.indexOf(src);
          if (at<0) {new Notice("请回正文检查图片引用。");return;}
          this.close();
          this.plugin.revealNoteOffset(this.path,at);
        },"arrow-up-right","wxs-link wxs-issue");
        locate.disabled=this.host.stale() || frozen;
      }
      if (check.links) review.createEl("small",{text:`${check.links} 个外链，粘贴后请核对可用性。`});
    }
    main.scrollTop = gridTop;
    nav.scrollTop = left;
    tools.scrollTop = right;
  }

  private renderInspector() {
    const box = this.inspector;
    if (!box) return;
    box.empty();
    const row = box.createDiv({ cls: "wxs-row" });
    row.createEl("h3", { text: "段落样式" });
    const picked = this.article?.querySelector<HTMLElement>(".is-picked");
    if (!picked) {
      box.createEl("p", { cls: "wxs-snippet", text: "点选正文或小标题，调整样式。" });
      return;
    }
    button(row, "取消选段", () => {
      this.key = "";
      picked.classList.remove("is-picked");
      picked.setAttribute("aria-pressed", "false");
      this.renderInspector();
      picked.focus({ preventScroll: true });
    }, "", "wxs-link");
    const grid=box.createDiv({cls:"wxs-pair"});
    const choice=this.state.blockStyles?.[this.key]??"";
    for (const [id,label,icon] of blockOptions) {
      const b=button(grid,label,()=>void this.applyBlock(id),icon);
      b.disabled = this.busy || this.host.busy() || this.host.stale();
      b.setAttribute("aria-pressed",String(id===choice));
    }
  }

  private async applyBlock(style:BlockStyle | "") {
    const state=this.state, before=state.blockStyles, next={...before};
    if (style) next[this.key]=style;
    else delete next[this.key];
    await this.save(()=>{state.blockStyles=next;},()=>{state.blockStyles=before;});
  }

  private async storePreset(change:LayoutPreset|string) {
    const data=this.plugin.data, before=data.layoutPresets;
    try {
      const next=updatePresets(before??[],change);
      await this.save(()=>{data.layoutPresets=next;},()=>{data.layoutPresets=before;},()=>{
        this.formOpen=false;this.removeName="";this.draft="";
      });
    } catch(error){new Notice(message(error));}
  }

  private async save(apply:()=>void,rollback:()=>void,done?:()=>void) {
    if(this.busy || this.closed) return;
    this.busy=true;
    apply();
    this.refresh();
    try { await this.plugin.persist(); done?.(); }
    catch(error){rollback();new Notice("保存失败："+message(error));}
    finally { this.busy=false;this.host.refresh(); }
  }
}
