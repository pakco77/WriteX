import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BUILTIN_THEMES } from "../src/themeBuiltins.ts";
import type { ThemeCatalogEntry } from "../src/themeCatalog.ts";
import { ThemeInstaller } from "../src/themeInstaller.ts";
import { ThemeService } from "../src/themeService.ts";
import { ThemeStore } from "../src/themeStore.ts";

const catalog: ThemeCatalogEntry[] = Object.values(BUILTIN_THEMES).map(theme => ({
  id: theme.manifest.id,
  name: theme.manifest.name,
  version: theme.manifest.version,
  delivery: "builtin",
  defaultInstalled: true,
  author: theme.manifest.author,
  license: theme.manifest.license,
  sourceUrl: theme.manifest.sourceUrl,
  minWriteXVersion: theme.manifest.minWriteXVersion,
}));

function normalizeSources(html: string): string {
  return html.replace(/\bsrc="[^"]*"/g, 'src="<image>"');
}

test("preview copy and sync share one semantic render and differ only by image src", async t => {
  const root = await mkdtemp(join(tmpdir(), "writex-theme-integration-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ThemeStore(root);
  const service = new ThemeService({
    store,
    installer: new ThemeInstaller(store, catalog, async () => new Uint8Array()),
    catalog,
  });
  await service.initialize();
  const markdown = "# 标题\n\n正文 **重点**\n\n![一](one.png)\n\n![二](two.png)";
  const preview = service.render(markdown, "default", source => `app://${source}`).html;
  const copy = service.render(markdown, "default", source => `data:image/png;base64,${source}`).html;
  const sync = service.render(markdown, "default", source => `write-image://${source}`).html;

  assert.equal(normalizeSources(preview), normalizeSources(copy));
  assert.equal(normalizeSources(copy), normalizeSources(sync));
  assert.ok(sync.indexOf("write-image://one.png") < sync.indexOf("write-image://two.png"));
});

test("production preview copy and sync contain no legacy Skill render branch", async () => {
  const [view, sync] = await Promise.all([
    readFile(new URL("../src/view.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/sync.ts", import.meta.url), "utf8"),
  ]);
  assert.match(view, /renderCopyHtml[\s\S]*themeService\.render\(/);
  assert.match(sync, /themeService\.render\(/);
  assert.doesNotMatch(`${view}\n${sync}`, /isSkillBackedTheme|layoutSkillNamesForTheme|isFreshSkillRender|replaceSkillImageSources/);
});

test("plain-note layout is explicit, uses the article title, and survives changing image resolver, theme or layout mode", async t => {
  const root = await mkdtemp(join(tmpdir(),"writex-article-layout-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store=new ThemeStore(root);
  const service=new ThemeService({ store, installer:new ThemeInstaller(store,catalog,async()=>new Uint8Array()), catalog });
  await service.initialize();
  const md="怎么记录？\n\n记录请求的耗时，字段使用 request_timeout_ms。\n\n![示例](a.png)";
  const auto={mode:"auto" as const,title:"监控手册"}, source={...auto,mode:"source" as const};
  const before=service.render(md,"default").html;
  assert.equal(service.render(md,"default",undefined,source).html,before);
  const imageUrls=["app:///a.png","data:image/png;base64,AA==","https://write.invalid/assets/example"];
  const rendered=imageUrls.map(url=>service.render(md,"default",()=>url,auto).html);
  rendered.forEach((html,i)=>assert.ok(html.includes(imageUrls[i])));
  assert.match(rendered[0],/>request_timeout_ms<\/code>/);
  assert.equal(normalizeSources(rendered[0]),normalizeSources(rendered[1]));
  assert.equal(normalizeSources(rendered[0]),normalizeSources(rendered[2]));
  assert.notEqual(before,rendered[0]);
  assert.equal(service.render(md,"default").html,before);
  const renamed="只有一个内容段落，笔记标题取自文件名。";
  assert.match(service.render(renamed,"default",undefined,auto).html,/监控手册/);
  assert.match(service.render(renamed,"default",undefined,{...auto,title:"新文件名"}).html,/新文件名/);
  const yaml="---\ntitle: 实验日报\n---\n准备工作\n\n记录基线之后再开始测量。";
  assert.match(service.render(yaml,"default",undefined,auto).html,/<h1[^>]*>实验日报<\/h1>/);
});

test("changing a theme applies it to fresh editor text; preview, clipboard and draft use the note's same layout policy",async()=>{
  const src=async(name:string)=>readFile(new URL("../src/"+name,import.meta.url),"utf8");
  const [view,sync]=await Promise.all([src("view.ts"),src("sync.ts")]);
  const select=view.slice(view.indexOf("private async selectPreviewTheme("),view.indexOf("private async switchTab("));
  assert.match(select,/mode: ArticleLayoutMode = "auto"/);
  assert.match(select,/await this\.loadPreview\(/);
  assert.match(select,/state\.articleLayout = mode/);
  assert.match(view,/read: \(\) => this\.plugin\.readNoteMarkdown\(notePath\)/);
  assert.match(view,/renderCopyHtml\([\s\S]*?layoutForNote\(/);
  assert.match(view,/const rendered = this\.plugin\.themeService\.render\([\s\S]{0,330}layoutForNote\(/);
  assert.match(sync,/const layout = layoutForNote\(plugin\.getNoteState\(notePath\), notePath\)/);
  assert.match(sync,/const originalMarkdown = await plugin\.readNoteMarkdown\(notePath\)/);
  assert.match(sync,/layout\.mode === "auto"[\s\S]{0,160}auto-v2/);
});

test("the editorial preview and written Markdown have the same layout; native source mode stays untouched", async t => {
  const root=await mkdtemp(join(tmpdir(),"writex-portable-body-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store=new ThemeStore(root), s=new ThemeService({store,catalog,installer:new ThemeInstaller(store,catalog,async()=>new Uint8Array())});
  await s.initialize();
  const fixture=await readFile(new URL("./fixtures/editorial-body.md",import.meta.url),"utf8");
  const md="---\ntitle: 等待到底发生在哪里？\n---\n"+fixture+"\n![图](photo.png)\n\n> [!writex-material]\n> 私有资料 sample_ms";
  const mode={mode:"auto" as const,title:"记录"},plan=s.bodyFormatting(md);
  assert.ok(plan.edits.length>0);
  const original=s.render(md,"default",undefined,{...mode,mode:"source"}).html;
  const urls=["app:///photo.png","data:image/png;base64,AA==","https://write.invalid/assets/test"];
  const variants=urls.map(url=>s.render(md,"default",()=>url,mode));
  assert.ok(!original.includes("<ul"));assert.ok(variants[0].html.includes("<ul"));
  assert.deepEqual(variants[0].imageSources,["photo.png"]);
  assert.ok(!variants[0].html.includes("私有资料"));
  for(let i=0;i<urls.length;i++) {
    assert.equal(variants[i].html,s.render(plan.markdown,"default",()=>urls[i],mode).html);
    assert.equal(normalizeSources(variants[i].html),normalizeSources(variants[0].html));
  }
  const withoutPlan=s.render(md,"default").html;
  assert.equal(withoutPlan,original);
});

test("portable body formatting works in an imported layout without optional bold, code or list mappings",async t=>{
  const root=await mkdtemp(join(tmpdir(),"writex-body-minimal-"));t.after(()=>rm(root,{recursive:true,force:true}));
  const store=new ThemeStore(root),s=new ThemeService({store,catalog,installer:new ThemeInstaller(store,catalog,async()=>new Uint8Array())});
  await s.initialize();
  const theme=structuredClone(BUILTIN_THEMES.default);
  theme.manifest.id="portable-minimal";
  for(const k of ["strong","inlineCode","unorderedList","listItem"] as const)delete theme.mapping[k];
  await s.import(new TextEncoder().encode(JSON.stringify(theme)));
  const md="字段 sample_ms 用来保存处理时间。\n\n第一步：读取数值。\n第二步：核对单位。";
  const html=s.render(md,theme.manifest.id,undefined,{mode:"auto",title:"记录"}).html;
  assert.ok(html.includes("<li>")&&html.includes("<code>sample_ms</code>")&&html.includes("核对单位"));
});
