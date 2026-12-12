import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("settings expose media and accounts without a writing provider; sync keeps its comment controls",async()=>{
  const [main,sync]=await Promise.all(["main","sync"].map(file=>readFile(new URL(`../src/${file}.ts`,import.meta.url),"utf8")));
  const settings=main.slice(main.indexOf("class AgentSettingTab"));
  for(const name of ["公众号账号设置","图片与封面","选题与统计","排版包编译","WriteX云服务"]) {
    assert.ok(settings.includes(`createSettingsGroup(containerEl, "${name}")`));
  }
  assert.match(settings,/createEl\("details"/);
  assert.match(settings,/createEl\("summary"/);
  assert.doesNotMatch(settings,/写作配方|写作 API|正文显示情绪色条|选题分析 Agent/);
  assert.match(sync, /private commentsEnabled = true/);
  assert.match(sync, /默认开启，可在本次同步前关闭。/);
});

test("preview uses an article category and visual template selector and local ThemeService rendering", async () => {
  const view = await readFile(new URL("../src/view.ts", import.meta.url), "utf8");
  const preview = view.match(/private renderPreview\([\s\S]*?private async switchTab/)?.[0] ?? "";

  assert.equal((preview.match(/createEl\("select"/g) ?? []).length, 2);
  assert.match(preview,/文章类型/);
  assert.match(preview,/视觉模板/);
  assert.match(preview,/themeGroups\(themes\)/);
  assert.match(preview, /管理排版/);
  assert.match(preview, /themeService\.listThemes\(\)/);
  assert.match(preview, /themeService\.render\(/);
  assert.match(preview, /state\.themeId = selectedId/);
  assert.match(preview, /await this\.plugin\.themeService\.install\(selectedId\)/);
  assert.match(preview, /theme\.value = group\.items\.some/);
  assert.match(preview, /正在安装|正在下载|正在校验|等待网络/);
  assert.match(preview, /重试/);
  assert.doesNotMatch(preview, /layoutSkillNamesForTheme|isSkillBackedTheme|runSkillPreviewRender/);
  assert.doesNotMatch(preview, /生成排版|排版已过期|未安装对应排版 Skill/);
});

test("preview subscribes to theme changes and preserves the last valid HTML", async () => {
  const view = await readFile(new URL("../src/view.ts", import.meta.url), "utf8");

  assert.match(view, /themeService\.subscribe\(\(\) => this\.render\(\)\)/);
  assert.match(view, /this\.unsubscribeThemeService\?\.\(\)/);
  assert.match(view, /private previewHtml = ""/);
  assert.match(view, /private previewRenderError = ""/);
  assert.match(view, /this\.previewHtml = rendered\.html/);
  assert.match(view, /catch \(error\)[\s\S]*this\.previewRenderError = errorMessage\(error\)/);
  assert.match(view, /article\.appendChild\(sanitizeHTMLToDom\(this\.previewHtml\)\)/);
  assert.doesNotMatch(view, /article\.innerHTML/);
});

test("directory-review UI rules use Obsidian helpers instead of forbidden DOM shortcuts", async () => {
  const [themeLibrary, view] = await Promise.all([
    readFile(new URL("../src/themeLibraryModal.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/view.ts", import.meta.url), "utf8"),
  ]);

  assert.match(themeLibrary, /preview\.appendChild\(sanitizeHTMLToDom\(this\.html\)\)/);
  assert.doesNotMatch(themeLibrary, /innerHTML|createContextualFragment/);
  const studio=await readFile(new URL("../src/studio.ts", import.meta.url),"utf8");
  assert.doesNotMatch(studio,/innerHTML|createContextualFragment/);
  assert.match(studio,/sanitizeHTMLToDom\(result.html\)/);
});

test("editor debounce is local and copy or sync require a usable current theme", async () => {
  const [view, main] = await Promise.all([
    readFile(new URL("../src/view.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/main.ts", import.meta.url), "utf8"),
  ]);
  const editorChange = view.match(/workspace\.on\("editor-change"[\s\S]*?\}\)\);/)?.[0] ?? "";

  assert.match(editorChange, /window\.setTimeout/);
  assert.match(editorChange, /this\.render\(\)/);
  assert.doesNotMatch(editorChange, /Agent|Skill|generate|runtime/);
  assert.match(view, /private isPreviewThemeReady\(\): boolean/);
  assert.match(view, /copy\.disabled = [^;]*!this\.isPreviewThemeReady\(\)/);
  assert.match(view, /sync\.disabled = [^;]*!this\.isPreviewThemeReady\(\)/);
  assert.doesNotMatch(main, /async generateSkillRender\(/);
});

test("rename or deletion closes the studio; gallery asset sync stays local", async () => {
  const [view, main] = await Promise.all(["view","main"].map(file=>readFile(new URL(`../src/${file}.ts`,import.meta.url),"utf8")));
  assert.match(main, /vault\.on\("rename"/);
  assert.match(view,/vault\.on\("rename"[\s\S]*?studio\?\.close\(\)[\s\S]*?this\.notePath = file\.path/);
  assert.match(view,/vault\.on\("delete"[\s\S]*?this\.switchNote\(""\)/);
  assert.match(main, /syncReferencedImages/);
  assert.match(view, /editor-change[\s\S]*scheduleReferencedImageSync/);
  assert.match(view, /tab === "gallery"[\s\S]*syncReferencedImages/);
});

test("gallery image dragging shows the image under the pointer and a valid-editor state", async () => {
  const [view, styles] = await Promise.all([
    readFile(new URL("../src/view.ts", import.meta.url), "utf8"),
    readFile(new URL("../styles.css", import.meta.url), "utf8"),
  ]);
  const drag = view.match(/private armImageDrag\([\s\S]*?\n  \}/)?.[0] ?? "";
  assert.match(drag, /oa-image-drag-ghost/);
  assert.match(drag, /this\.resourcePath\(asset\)/);
  assert.match(drag, /ghost\.toggleClass\("is-over-editor"/);
  assert.match(drag, /ghost\.style\.transform/);
  assert.match(styles, /\.oa-image-drag-ghost[\s\S]*?position:\s*fixed/);
  assert.match(styles, /\.oa-image-drag-ghost\.is-over-editor/);
});

test("topic library opens local Markdown, with no chat, ratings or prompt builder",async()=>{
  const topics=await readFile(new URL("../src/topicLibraryView.ts",import.meta.url),"utf8");
  assert.match(topics,/associateTopicArticle/);
  assert.match(topics,/createTopicArticle/);
  assert.doesNotMatch(topics,/continueTopicToChat|analyzeTopic|写作配方/);
});

test("WriteX branding changes user-facing copy but preserves compatibility identifiers", async () => {
  const [manifest, versions, pkg, packageLock, view, main, sync, relay] = await Promise.all([
    readFile(new URL("../manifest.json", import.meta.url), "utf8"),
    readFile(new URL("../versions.json", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../package-lock.json", import.meta.url), "utf8"),
    readFile(new URL("../src/view.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/main.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/sync.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/writeRelay.ts", import.meta.url), "utf8"),
  ]);
  const metadata = JSON.parse(manifest);
  const lock = JSON.parse(packageLock);
  assert.deepEqual([metadata.id, metadata.name, metadata.version], ["writex", "WriteX", "1.0.0"]);
  assert.equal(metadata.minAppVersion, "1.11.4");
  assert.equal(JSON.parse(versions)["1.0.0"], "1.11.4");
  assert.equal(JSON.parse(pkg).name, "writex");
  assert.equal(JSON.parse(pkg).version, "1.0.0");
  assert.equal(lock.name, "writex");
  assert.equal(lock.version, "1.0.0");
  assert.equal(lock.packages[""].name, "writex");
  assert.equal(lock.packages[""].version, "1.0.0");
  // v0.7：面板左上角的 logo 换成 ⚙ 设置；WriteX 名称和萌芽图标仍在 Obsidian 视图标签与侧栏上。
  assert.match(view, /override getDisplayText\(\): string \{\s*return "WriteX";/);
  assert.match(view, /"aria-label": "WriteX 设置"/);
  assert.match(view, /export const WRITEX_ICON = "sprout"/);
  assert.match(view, /override getIcon\(\): string \{\s*return WRITEX_ICON;/);
  assert.doesNotMatch(main, /addIcon\(\s*WRITEX_ICON,/);
  assert.match(main, /addRibbonIcon\(WRITEX_ICON, "打开 WriteX"/);
  assert.doesNotMatch(`${view}\n${main}`, /return "bot"|addRibbonIcon\("pen-line"/);
  assert.match(`${view}\n${main}\n${sync}`, /WriteX 积分/);
  assert.match(relay, /X-Write-Relay-Key/);
  assert.match(sync, /write-wechat-theme/);
});

test("image generation keeps a visible timer and Agent cancellation", async () => {
  const [view, styles] = await Promise.all([
    readFile(new URL("../src/view.ts", import.meta.url), "utf8"),
    readFile(new URL("../styles.css", import.meta.url), "utf8"),
  ]);
  assert.match(view, /this\.imageController\?\.abort\(\)/);
  assert.match(view, /已等待 \$\{minutes\}:\$\{remainder\}/);
  assert.match(view, /停止生图/);
  assert.match(view, /window\.setInterval\(\(\) => this\.updateImageProgress\(\), 1000\)/);
  assert.match(styles, /\.oa-image-progress-spinner svg/);
  assert.match(styles, /animation:\s*oa-spin/);
});

test("sidebar keeps 375 by 813 logical preview and fits narrow panes", async () => {
  const [view, styles] = await Promise.all([
    readFile(new URL("../src/view.ts", import.meta.url), "utf8"),
    readFile(new URL("../styles.css", import.meta.url), "utf8"),
  ]);
  const device = styles.match(/\.wx-phone \s*\{[^}]*\}/s)?.[0] ?? "";
  const stage = styles.match(/\.oa-preview-stage\s*\{[^}]*\}/s)?.[0] ?? "";
  const article = styles.match(/\.wx-phone-content\s*\{[^}]*\}/s)?.[0] ?? "";
  assert.match(device, /width:\s*375px/);
  assert.match(device, /height:\s*813px/);
  assert.match(device, /flex:\s*0 0 375px/);
  assert.doesNotMatch(device, /min\(|aspect-ratio|max-height:\s*100%|transform/);
  assert.match(stage, /overflow:\s*auto/);
  assert.match(stage, /align-items:\s*flex-start/);
  assert.match(stage, /justify-content:\s*flex-start/);
  assert.match(styles, /zoom:[^;]*100cqw[^;]*100cqh/);
  assert.match(device, /margin:\s*auto/);
  assert.match(article, /overflow-y:\s*auto/);
  assert.doesNotMatch(view, /--oa-device-width|--oa-device-height|--oa-device-ratio/);
});

test("Write Cloud entry is a resumable free trial without invite or endpoint friction", async () => {
  const [main, cloud, types] = await Promise.all([
    readFile(new URL("../src/main.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/writeCloud.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/types.ts", import.meta.url), "utf8"),
  ]);

  assert.match(main, /Write Cloud · 免费体验 8 次同步/);
  assert.match(main, /开始免费体验/);
  assert.match(main, /CLOUD_INSTALLATION_TOKEN_ID/);
  assert.doesNotMatch(main, /pendingCloudInvite|输入一次性邀请码/);
  assert.match(cloud, /\/v1\/auth\/trial/);
  assert.match(types, /https:\/\/cloud\.write\.pakcochan\.com/);
});

test("the final confirmation is rendered at the top of its sync step", async () => {
  const sync = await readFile(new URL("../src/sync.ts", import.meta.url), "utf8");
  const render = sync.match(/private render\(\): void \{[\s\S]*?private renderMeta/)?.[0] ?? "";
  const confirmation = render.indexOf("this.renderConfirmation(container)");

  assert.notEqual(confirmation, -1);
  for (const detail of [
    "this.renderTitle(container)",
    "this.renderMeta(container)",
    "this.renderIssues(container)",
    "this.renderCover(container)",
    "this.renderComments(container)",
  ]) assert.ok(confirmation < render.indexOf(detail), `最后确认应位于 ${detail} 之前`);
});

test("sync distinguishes visible text from final HTML limits and gives animated GIFs a copy route", async () => {
  const sync = await readFile(new URL("../src/sync.ts", import.meta.url), "utf8");
  assert.match(sync, /measureWeChatContent/);
  assert.match(sync, /可见正文/);
  assert.match(sync, /排版 HTML/);
  assert.match(sync, /formatBytes\(metrics\.htmlBytes\)/);
  assert.match(sync, /转为复制微信格式/);
  assert.match(sync, /精简排版并预览/);
  assert.match(sync, /previewCompactLayout\(this\.notePath\)/);
  assert.match(sync, /openCopyPlanForNote\(this\.notePath\)/);
  const view = await readFile(new URL("../src/view.ts", import.meta.url), "utf8");
  assert.match(view, /async openCopyPlanForNote\(notePath: string\)/);
});


test("工作室用类型选择器过滤实稿缩略图；点段落时显示样式，退出选段后收起",async()=>{
  const studio=await readFile(new URL("../src/studio.ts", import.meta.url),"utf8");
  assert.match(studio,/createEl\("select".*文章类型/);
  assert.match(studio,/wxs-miniature/);
  assert.match(studio,/if \(!picked\)[\s\S]+?return;[\s\S]+?blockOptions/);
  assert.match(studio,/取消选段/);
  assert.match(studio,/wxs-article[\s\S]{0,130}手机预览/);
  assert.doesNotMatch(studio,/wxs-paper-header|wxs-types/);
});

test("侧栏使用 iPhone 框，保留模板管理和手动刷新", async()=>{
  const view=await readFile(new URL("../src/view.ts",import.meta.url),"utf8");
  assert.match(view,/createPhonePreview\(stage, "oa-wechat-article"/);
  assert.match(view,/aria-label.?: ?["']管理排版/);
  assert.match(view,/aria-label.?: ?["']刷新预览/);
  assert.match(view,/aria-pressed.*auto/);
});

test("工作室常态显示阅读信息，复制期间替换为进度和取消操作",async()=>{
  const studio=await readFile(new URL("../src/studio.ts",import.meta.url),"utf8");
  const summary=studio.slice(studio.indexOf('cls:"wxs-summary"'),studio.indexOf('const section ='));
  assert.match(summary,/busy\(\)[\s\S]+host\.progress\(\)[\s\S]+取消[\s\S]+host\.cancel[\s\S]+else[\s\S]+check\.chars/);
});

test("所有排版预览共用 iPhone 框，框体留在预览层", async () => {
  const read = (name: string) => readFile(new URL("../src/" + name + ".ts", import.meta.url), "utf8");
  const [studio,library,visual,renderer,sync,cards] = await Promise.all(
    ["studio","themeLibraryModal","visualExport","themeRenderer","sync","visualExportCards"].map(read)
  );
  for (const cls of ["wxs-article","wxs-miniature"]) assert.ok(studio.includes('createPhonePreview(') && studio.includes('"' + cls + '"'));
  assert.equal(studio.match(/createPhonePreview\(/g)?.length,2);
  assert.equal(library.match(/createPhonePreview\(/g)?.length,2);
  assert.match(visual,/createPhonePreview\(/);
  assert.doesNotMatch([renderer,sync,cards].join(""),/wx-phone|createPhonePreview/);
  const frame = await read("phonePreview");
  for(const part of ["wx-phone-island","wx-phone-status","wx-phone-home","wx-phone-content"]) assert.ok(frame.includes(part),part);
});
