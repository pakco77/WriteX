import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { BUILTIN_THEMES } from "../src/themeBuiltins.ts";
import { validateThemePackage } from "../src/themeSchema.ts";
import { DEFAULT_SETTINGS } from "../src/types.ts";
import { themeGroups, articleCheck, hasDraftRoute, updatePresets, shortSample } from "../src/studioModel.ts";

test("按文章类型选视觉模板，分组覆盖新装模板、第三方导入和下载项", () => {
  for(const id of ["bench-manual","letterpress-weekly","contact-print","oral-history","morning-brief"]) {
    const theme = BUILTIN_THEMES[id];
    assert.equal(theme.manifest.id,id);
    assert.ok(validateThemePackage(theme).ok);
  }
  const offline = Object.keys(BUILTIN_THEMES).map(id=>({id}));
  assert.equal(themeGroups(offline).length,6);
  const items = [...offline, {id:"ticket"}, {id:"mine"}];
  const groups = themeGroups(items);
  assert.deepEqual(groups.flatMap(g=>g.items.map(t=>t.id)).sort(),items.map(t=>t.id).sort());
  assert.deepEqual(themeGroups([]),[]);
  assert.deepEqual(themeGroups([...items, { id:"jiamu-terracotta-tech" }]),groups);
  const tech = groups.find(g=>g.label==="技术教程")!;
  assert.ok(tech.items.some(t=>t.id==="jiamu-terracotta-tech"));
  assert.ok(groups.some(g=>g.items.some(t=>t.id==="mine") && g.label==="其他模板"));
});
test("发稿检查仅看文中图，区分无法定位的图片和外部链接，排除内部素材及代码", () => {
  const md = "---\ntitle: 笔记\n---\n正文\n\n![[good.png]]\n\n![[不存在.jpg]]\n\n![示例](https://example.com/1.png)\n\n[出处](https://example.com)\n\n```\n![[code.png]]\n```\n\n> [!writex-material]\n> ![[private.jpg]]";
  const check=articleCheck(md,source=>source==="good.png");
  assert.equal(check.imageCount,3);
  assert.deepEqual(check.missing,["不存在.jpg"]);
  assert.equal(check.remote.length,1);
  assert.equal(check.links,1);
  const sample=shortSample(md,"标题");
  assert.ok(sample.includes("正文"));
  assert.doesNotMatch(sample,/private|good.png|code.png|https:/);
});
test("免配置复制与连接草稿区分当前路线", () => {
  const local={...DEFAULT_SETTINGS,relayUrl:"https://example.com",hasRelayKey:true};
  assert.equal(hasDraftRoute(DEFAULT_SETTINGS),false);
  assert.equal(hasDraftRoute(local),true);
  assert.equal(hasDraftRoute({...local,syncRoute:"write-cloud"}),false);
  assert.equal(hasDraftRoute({...local,syncRoute:"write-cloud",hasCloudToken:true,cloudAccountId:"a",cloudConnectionId:"b"}),true);
});
test("品牌方案带走模板、配色和模式，不覆盖同名方案或携带文章内容", () => {
  const a = {name:" 协作 ",themeId:"bench-manual",paletteId:"pine",mode:"auto" as const};
  const first=updatePresets([],a);
  assert.deepEqual(first,[{...a,name:"协作"}]);
  assert.throws(()=>updatePresets(first,a),/同名/);
  assert.throws(()=>updatePresets(first,{...a,name:"  "}),/名称/);
  assert.deepEqual(updatePresets(first,"协作"),[]);
  assert.equal(first.length,1);
});
test("工作室使用本地输出和交互式预览，草稿变更识别样式、色板",async()=>{
  const file=(name:string)=>readFile(new URL("../src/"+name,import.meta.url),"utf8");
  const [studio,sync,view]=await Promise.all(["studio.ts","sync.ts","view.ts"].map(file));
  assert.match(studio,/interactive:\s*true/);
  assert.match(studio,/openVisualExport/);
  assert.match(studio,/data-wx-block/);
  assert.match(view,/openStudio\(/);
  assert.doesNotMatch(view,/renderChat\(|renderAiPicker\(|sendMessage\(|refreshSkills\(/);
  assert.match(sync,/rendererVersion = .*rendered\.layoutSignature[\s\S]+contentHash/);
});
test("免模型图卡和视频保存为库内附件，插图需单独选择且校验原文",async()=>{
  const read = (file:string)=> readFile(new URL("../src/"+file,import.meta.url),"utf8");
  const [visual,studio]=await Promise.all([read("visualExport.ts"),read("studio.ts")]);
  assert.match(visual,/getAvailablePathForAttachment/);
  assert.match(visual,/vault\.createBinary/);
  assert.doesNotMatch(visual,/modifyBinary|requestUrl|chatRuntime/);
  assert.match(studio,/view\.editor\.getValue\(\) !== md/);
  assert.match(visual,/插入正文/);
  for(const key of ["jiamu-terracotta-tech", "neurapress-smartisan"]) assert.ok(validateThemePackage(BUILTIN_THEMES[key]).ok);
});

test("工作室启动使用内置模板，预播走本地画布，避开写文件路径",async()=>{
  const read = (file:string)=>readFile(new URL("../src/"+file,import.meta.url),"utf8");
  const [main,visual,media]=await Promise.all([read("main.ts"),read("visualExport.ts"),read("visualExportMedia.ts")]);
  assert.doesNotMatch(main,/themeService\.bootstrapStarterThemes/);
  assert.match(visual,/播放预览/);
  assert.match(visual,/if \(!video\) return;[\s\S]+vault\.createBinary/);
  assert.match(media,/format \? canvas\.captureStream/);
});

test("图卡插入提示框后，发稿图片清单与预检包含同一张图", async () => {
  const {extractThemeImageSources} = await import("../src/themeMarkdown.ts");
  const note="> [!tip] 说明\n> 图示\n> ![[图卡.png]]";
  assert.deepEqual(articleCheck(note,()=>false).missing,["图卡.png"]);
  assert.deepEqual(extractThemeImageSources(note),["图卡.png"]);
});

test("手机缩略图用原稿的标题与多段文字，省去素材、代码和图片",()=>{
  const sample=shortSample("# 纸上\n\n开场。\n\n## 第一节\n\n前半段。\n\n## 第二节\n\n尾声。\n\n![[本地图.png]]\n\n> [!writex-material]\n> 私密记录","稿件");
  assert.match(sample,/^# 纸上[\s\S]*开场。[\s\S]*## 第一节[\s\S]*前半段。[\s\S]*## 第二节[\s\S]*尾声。/);
  assert.doesNotMatch(sample,/本地图|私密记录/);
});
