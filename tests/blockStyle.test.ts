import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { layoutForNote, type ArticleLayoutOptions } from "../src/articleLayout.ts";
import { BUILTIN_THEMES } from "../src/themeBuiltins.ts";
import { THEME_CATALOG } from "../src/themeCatalog.ts";
import { ThemeInstaller } from "../src/themeInstaller.ts";
import { ThemeService } from "../src/themeService.ts";
import { ThemeStore } from "../src/themeStore.ts";
import { migratePersistedData } from "../src/types.ts";

async function fixture(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), "writex-studio-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const store = new ThemeStore(path);
  const service = new ThemeService({
    store, catalog: THEME_CATALOG,
    installer: new ThemeInstaller(store, THEME_CATALOG, async () => { throw new Error("Unexpected download"); }),
    palettePreferences: { get: () => "warm", set: () => { throw new Error("Unexpected global write"); } },
  });
  await service.initialize();
  return { service, path };
}

const source: ArticleLayoutOptions = { mode: "source", title: "试稿" };
const studio = { ...source, interactive: true };
const targets = (html: string) => Array.from(html.matchAll(/class="wx-paragraph-target" data-wx-block="([a-z0-9]+)"/g), m => m[1]);

test("工作室点选正文与章节，副本不携带交互标识，不改动缓存或图片、链接及正文", async t => {
  const { service } = await fixture(t);
  const md = "# 主标题\n\n数据 [链接](https://example.org)\n\n核心数据\n\n![图](pic.png)\n\n原话\n\n步骤\n\n## 小节\n\n> [!writex-material]\n> 私有材料\n\n- 列表";
  const original = service.render(md, "compact");
  const preview = service.render(md, "compact", undefined, studio);
  const keys = targets(preview.html);
  assert.equal(keys.length, 5);
  assert.deepEqual(keys, preview.blockKeys);
  assert.equal(new Set(keys).size, 5);
  const styles = { [keys[0]]: "heading", [keys[1]]: "focus", [keys[2]]: "quote", [keys[3]]: "tip", [keys[4]]: "plain" } as const;
  const styled = layoutForNote({ blockStyles: styles }, "试稿.md");
  const edited = service.render(md, "compact", undefined, { ...styled, interactive: true });
  assert.deepEqual(targets(edited.html), keys);
  const copied = service.render(md, "compact", () => "app:///pic.png", styled);
  const draft = service.render(md, "compact", () => "write-image://pic", styled);
  assert.match(copied.html, /<h2>数据 <a href="https:\/\/example.org">链接<\/a><\/h2>/);
  assert.match(copied.html, /<strong>核心数据<\/strong>/);
  assert.match(copied.html, /<blockquote>.*原话.*<\/blockquote>/);
  assert.match(copied.html, /<section style="[^"]*border-left:[^"]*">.*步骤/);
  assert.match(copied.html, /<p>小节<\/p>/);
  assert.doesNotMatch(copied.html, /wx-paragraph-target|data-wx-block|私有材料/);
  assert.deepEqual(copied.imageSources, ["pic.png"]);
  assert.equal(copied.html.replace("app:///pic.png", "write-image://pic"), draft.html);
  assert.equal(copied.layoutSignature, draft.layoutSignature);
  assert.equal(copied.layoutSignature, edited.layoutSignature);
  assert.notEqual(copied.layoutSignature, original.layoutSignature);
  assert.equal(original.layoutSignature, "");
  assert.equal(service.render(md, "compact").html, original.html);
});

test("唯一段落跟随内容，重复段落独立；删除、增补同文或调换上下文不误套样式", async t => {
  const { service } = await fixture(t);
  const md = "甲\n\n相同\n\n乙\n\n相同\n\n丙";
  const keys = targets(service.render(md, "default", undefined, studio).html);
  assert.equal(keys.length, 5);
  assert.notEqual(keys[1], keys[3]);
  assert.deepEqual(targets(service.render(md, "compact", undefined, studio).html), keys);
  const layout = { ...source, blockStyles: { [keys[3]]: "quote", [keys[2]]: "focus" } } as const;
  const copy = (text: string) => service.render(text, "compact", undefined, layout).html;
  assert.match(copy("引子\n\n" + md), /<p>相同<\/p><p><strong>乙<\/strong><\/p><blockquote><p>相同<\/p><\/blockquote>/);
  assert.doesNotMatch(copy(md.replace("乙", "新内容")), /<strong>|<blockquote>/);
  assert.doesNotMatch(copy(md.replace("相同\n\n丙", "丙")), /<blockquote>/);
  assert.doesNotMatch(copy(md + "\n\n相同"), /<blockquote>/);
  assert.doesNotMatch(copy("乙\n\n相同\n\n甲\n\n相同\n\n丙"), /<blockquote>/);
});

test("题头摘要与推断提示保留原文；人工样式优先，恢复后重用推断结果", async t => {
  const { service } = await fixture(t);
  const theme = structuredClone(BUILTIN_THEMES.compact);
  theme.manifest.id = "studio-test";
  theme.mapping.articleHeader = "articleHeader";
  theme.components.articleHeader = { template: "<h1>{{children}}</h1><p>{{summary}}</p>" };
  theme.mapping.calloutTip = "tip";
  theme.components.tip = { template: '<section style="border:2px solid #333">{{title}}{{children}}</section>' };
  await service.import(new TextEncoder().encode(JSON.stringify(theme)));
  const md = "# 标题\n\n首段交代背景。\n\n提示：留意格式。\n\n结尾记录。";
  const auto = { ...studio, mode: "auto" } as const;
  const first = service.render(md, "studio-test", undefined, auto);
  const keys = targets(first.html);
  assert.equal(keys.length, 3);
  assert.deepEqual(keys, first.blockKeys);
  assert.match(first.html, /<span class="wx-paragraph-target"[^>]*>首段交代背景。<\/span>/);
  const after = service.render(md, "studio-test", undefined, {
    ...auto, blockStyles: { [keys[0]]: "quote", [keys[1]]: "plain", [keys[2]]: "tip" },
  });
  assert.deepEqual(targets(after.html), keys);
  assert.match(after.html, /<blockquote><p>首段交代背景。<\/p><\/blockquote>/);
  assert.match(after.html, /<p>提示：留意格式。<\/p>/);
  assert.match(after.html, /<section style="border:2px solid #333"><p>结尾记录。<\/p>/);
  assert.equal(service.render(md, "studio-test", undefined, auto).html, first.html);
});

test("文章色板、默认色与全局偏好互不覆盖；局部样式和预设可恢复", async t => {
  const { service } = await fixture(t);
  const theme = structuredClone(BUILTIN_THEMES.compact);
  const id = theme.manifest.id = "local-color";
  theme.tokens = { accent: "#222222" };
  theme.components.paragraph = { template: '<p style="color:{{tokens.accent}}">{{children}}</p>' };
  theme.palettes = [
    { id: "warm", name: "暖", tokens: { accent: "#AA3300" } },
    { id: "cool", name: "冷", tokens: { accent: "#0077CC" } },
  ];
  await service.import(new TextEncoder().encode(JSON.stringify(theme)));
  const md = "正文。";
  const [key] = targets(service.render(md, id, undefined, studio).html);
  const preset = { name: "刊物", themeId: id, paletteId: "cool", mode: "auto" };
  const state = migratePersistedData({
    notes: { "试稿.md": { layoutPalette: "cool", blockStyles: { [key]: "focus", invalid: "fake" } } },
    layoutPresets: [preset, null, { name: 123 }],
  });
  assert.deepEqual(state.layoutPresets, [preset]);
  assert.deepEqual(state.notes["试稿.md"].blockStyles, { [key]: "focus" });
  const layout = layoutForNote(state.notes["试稿.md"], "试稿.md");
  assert.equal(layout.paletteId, "cool");
  const local = service.render(md, id, undefined, layout);
  const inherited = service.render(md, id, undefined, source);
  const base = service.render(md, id, undefined, layoutForNote({ layoutPalette: "" }, "试稿.md"));
  assert.match(local.html, /#0077CC.*<strong>正文。<\/strong>/);
  assert.match(inherited.html, /#AA3300/);
  assert.match(base.html, /#222222/);
  assert.notEqual(inherited.layoutSignature, base.layoutSignature);
  assert.equal(service.getTheme(id, "").tokens.accent, "#222222");
  assert.equal(service.getTheme(id, "cool").tokens.accent, "#0077CC");
  assert.equal(service.getTheme(id).tokens.accent, "#AA3300");
});

test("与新内置主题同名的旧版导入包保留原有身份，损坏时禁止用内置替代", async t => {
  const { service, path } = await fixture(t);
  const theme = structuredClone(BUILTIN_THEMES.default);
  Object.assign(theme.manifest, { name: "旧刊", author: "旧作者", version: "2.0.0" });
  const bytes = new TextEncoder().encode(JSON.stringify(theme));
  const getRow = () => service.listThemes().find(item => item.id === "default")!;
  await service.import(bytes);
  await service.initialize();
  assert.equal(getRow().status, "installed");
  assert.equal(getRow().sourceType, "import");
  assert.equal(getRow().name, "旧刊");
  assert.equal(getRow().author, "旧作者");
  assert.equal(getRow().version, "2.0.0");
  assert.equal(new TextDecoder().decode((await service.export("default")).bytes), JSON.stringify(theme));
  await writeFile(join(path, ".writex/themes/default.writex-theme.json"), "bad");
  await service.initialize();
  assert.equal(getRow().status, "failed");
  assert.ok(getRow().error);
  assert.throws(() => service.getTheme("default"));
  await assert.rejects(service.export("default"));
});

test("工作室跨内置排版保留原文、链接、图片与选择；修改原文后失效的设置不影响草稿标识", async t => {
  const { service } = await fixture(t);
  const md = "# 手记\n\n照片说明。\n\n![图](a.png)\n\n早晨。\n\n阅读 [原文](https://example.org)\n\n出门。\n\n结尾。";
  const keys = targets(service.render(md, "default", undefined, studio).html);
  const styles = { [keys[0]]: "focus", [keys[1]]: "heading", [keys[2]]: "tip", [keys[3]]: "quote", [keys[4]]: "plain" } as const;
  for (const id of Object.keys(BUILTIN_THEMES)) {
    const preview = service.render(md, id, source => "app:///" + source, { ...studio, blockStyles: styles });
    assert.deepEqual(targets(preview.html), keys, id);
    assert.deepEqual(preview.blockKeys, keys, id);
    const copy = service.render(md, id, source => "app:///" + source, { ...source, blockStyles: styles });
    for (const word of ["手记", "照片说明。", "app:///a.png", "早晨。", "阅读", "原文", "https://example.org", "出门。", "结尾。"]) {
      assert.ok(copy.html.includes(word), id + " " + word);
    }
    assert.doesNotMatch(copy.html, /wx-paragraph-target|data-wx-block/);
  }
  const changed = service.render("换稿了。", "default", undefined, { ...source, blockStyles: styles });
  assert.equal(changed.layoutSignature, "");
});

test("同 ID 导入更名后内置版恢复，旧样式保留在新 ID", async t => {
  const { service } = await fixture(t);
  const theme = structuredClone(BUILTIN_THEMES["bench-manual"]);
  Object.assign(theme.manifest, { name: "前版工坊", version: "1.0.1" });
  await service.import(new TextEncoder().encode(JSON.stringify(theme)));
  await service.rename("bench-manual", "bench-legacy", "工坊旧刊");
  assert.equal(service.getTheme("bench-manual").manifest.name, "工坊手册");
  assert.equal(service.getTheme("bench-legacy").manifest.version, "1.0.1");
  assert.equal(service.listThemes().find(item => item.id === "bench-manual")?.status, "builtin");
});

test("新库用内置模板打开带提示、警示和金句的笔记，保留标题、原文与图片", async t => {
  const { service } = await fixture(t);
  const md = "> [!tip] 口径\n> 计时方法。\n> ![[图卡.png]]\n\n> [!warning] 风险\n> 参数有误。\n\n> [!note] 备注\n> 保留记录。\n\n> [!quote]\n> 这是一句摘录。";
  for (const id of Object.keys(BUILTIN_THEMES)) {
    const {html} = service.render(md, id, src=>"app:///"+src, studio);
    for (const word of ["口径","计时方法","图卡.png","风险","参数有误","备注","保留记录","这是一句摘录"]) {
      assert.ok(html.includes(word),id + " " + word);
    }
  }
});
