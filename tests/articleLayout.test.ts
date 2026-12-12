import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseInlineMarkdown, parseThemeMarkdown } from "../src/themeMarkdown.ts";
import { inferArticleLayout } from "../src/articleLayout.ts";
import { renderParsedTheme, renderTheme } from "../src/themeRenderer.ts";
import type { WriteXThemePackage } from "../src/themeSchema.ts";
import { BUILTIN_THEMES } from "../src/themeBuiltins.ts";

// Synthetic feature-rich theme: these plugin tests need neither a live vault nor an external theme repository.
const theme: WriteXThemePackage = structuredClone(BUILTIN_THEMES.default);
Object.assign(theme.components, {
  part: { template: "<h2><span>{{index}}</span><span>PART</span>{{children}}</h2>" },
  closing: { template: "<h2><span>///</span><span>LAST</span>{{children}}</h2>" },
  term: { template: '<span style="border-bottom:2px solid #aaa">{{content}}</span>' },
  metric: { template: '<span style="background:linear-gradient(180deg,transparent 60%,#ddd 60%)">{{content}}</span>' },
});
Object.assign(theme.mapping, { heading2: "part", heading2Closing: "closing", underline: "term", highlight: "metric" });
const md = readFileSync(new URL("./fixtures/plain-article-layout.md", import.meta.url), "utf8");
const layout = (text: string, title = "", t = theme) => renderParsedTheme(inferArticleLayout(parseThemeMarkdown(text), title), t).html;
test("unmarked article gains a title, true sections, the theme's term style, a metric and an identifier without changing the cached nodes", () => {
  const nodes = parseThemeMarkdown(md), copy = structuredClone(nodes);
  const plan = inferArticleLayout(nodes, "首个词元要等多久？"), formatted = renderParsedTheme(plan, theme).html;
  assert.deepEqual(copy, nodes);
  assert.equal(formatted, layout(md, "首个词元要等多久？"));
  assert.equal(plan.filter(n => n.kind === "heading1").length, 1);
  assert.deepEqual(plan.filter(n => n.kind === "heading2").map(n => n.sourceText), ["怎么测？", "结语"]);
  for (const val of [">01<", ">PART<", ">///<", ">LAST<", ">ttft_ms</code>"]) assert.ok(formatted.includes(val), val);
  assert.match(formatted, /<span style="[^"]*border-bottom:2px[^"]*">首词元延迟<\/span>/);
  assert.match(formatted, /<span style="[^"]*linear-gradient[^"]*">420 毫秒<\/span>/);
  assert.equal((formatted.match(/首个词元要等多久？/g) ?? []).length, 1);
  for (const s of ["420 毫秒", "3 秒", "第一个词元抵达", "怎么测？"]) assert.ok(formatted.includes(s));
  assert.doesNotMatch(renderTheme(md, theme).html, /PART|LAST|>ttft_ms<\/code>/);
  const other = layout(md, "首个词元要等多久？", BUILTIN_THEMES.default);
  assert.match(other, /<strong[^>]*>首词元延迟<\/strong>/);
});
test("dense prose gets reading breaks at sentence boundaries without changing any text or inventing headings", () => {
  const sentence = "相同的模型在两台机器上给出了不同的结果。";
  const body = sentence.repeat(13);
  const plan = inferArticleLayout(parseThemeMarkdown(body), "现场记录");
  assert.ok(plan.filter(n => n.kind === "paragraph").length >= 2);
  assert.deepEqual(plan.filter(n => n.kind === "heading2"), []);
  assert.equal(plan.filter(n => n.kind === "paragraph").map(n => n.sourceText).join(""), body);
  assert.equal(plan[0].kind, "heading1");
});
test("explicit structure, code, links, lists, tables, images and authored emphasis keep their semantics", () => {
  const md = "# 手写标题\n\n**已有强调**、[文档](https://example.org/foo)和 `request_timeout_ms`。\n\n## 原有章节\n\n> 引语\n\n- 清单\n\n| 量 | 值 |\n| --- | --- |\n| x | 12 |\n\n```js\nconst a = '==x==';\n```\n\n![图](chart.png)";
  const raw = parseThemeMarkdown(md);
  assert.deepEqual(inferArticleLayout(raw, "私有文件名"), raw);
  assert.equal(layout(md, "私有文件名"), renderTheme(md, theme).html);
  assert.deepEqual(parseInlineMarkdown("request_timeout_ms"), [{ kind: "text", value: "request_timeout_ms" }]);
  assert.match(layout("字段 request_timeout_ms 用于记录超时。"), />request_timeout_ms<\/code>/);
  assert.deepEqual(inferArticleLayout([], "空稿"), []);
  assert.doesNotMatch(layout("一句话。", "未命名"), /<h1|PART/);
});
test("prose with no headings or markup can surface a key sentence and a repeated topic; soft wraps do not become headings", () => {
  const text = "夜班列车穿过河谷。站台广播响起的时候，候车的人没有抬头。\n\n我记住的是站台广播，不是车轮声。\n\n进站之前，\n有个孩子抬头看了看。";
  const p = inferArticleLayout(parseThemeMarkdown(text), "夜班日记");
  const html = renderParsedTheme(p, theme).html;
  assert.equal(p.filter(n => n.kind === "heading2").length, 0);
  assert.match(html, /<span style="[^"]*border-bottom[^"]*">[^<]*(?:站台|广播)[^<]*<\/span>/);
});
test("only standalone authored quotations and labelled tips become feature blocks", () => {
  const nodes = inferArticleLayout(parseThemeMarkdown("一段开场说明，交代观察的背景。\n\n“工具的速度，不等于人的速度。”\n\n注意：删除样本前要保留原始记录。"), "观察笔记");
  assert.ok(nodes.some(n => n.kind === "quoteCard"));
  assert.ok(nodes.some(n => n.kind === "calloutWarning"));
  assert.ok(!inferArticleLayout(parseThemeMarkdown("工具的速度，不等于人的速度。"), "").some(n => n.kind === "quoteCard"));
});
test("a plain long article can use an existing topic sentence as a section, without making up a title or repeating the sentence", () => {
  const body = ["午后我们走进机房，屏幕上显示着正在运行的任务。", "我连续记录了几个小时，每次测试都用同一个输入。", "这组记录最初看起来没有异常，后面却出现了波动。", "问题出在排队。模型没有变慢，请求是等在队列里没有被处理。", "采样窗口改成十秒后，等待时间的变化才变得清楚。"].join("\n\n");
  const plan = inferArticleLayout(parseThemeMarkdown(body), "机房笔记");
  assert.ok(plan.some(n => n.kind === "heading2" && n.sourceText === "问题出在排队。"));
  assert.equal(plan.filter(n => "sourceText" in n).map(n => n.sourceText).join(""), "机房笔记" + body.replaceAll("\n\n", ""));
});
test("a theme without optional quote, callout, headings or code components can still lay out bare prose", () => {
  const limited = structuredClone(theme);
  for (const k of ["quoteCard", "calloutWarning", "heading1", "heading2", "inlineCode"] as const) delete limited.mapping[k];
  const md = "读数手册\n\n从第一条记录开始，观察现场数据。\n\n怎么测？\n\n读取 wait_ms 的值。\n\n“先看原始记录，再讨论解释。”\n\n注意：备份原始数据。";
  const html = layout(md, "读数手册", limited);
  for (const s of ["读数手册", "怎么测？", "wait_ms", "先看原始记录", "注意：备份原始数据。"]) assert.ok(html.includes(s), s);
});
test("prefer a product name over conversational filler and do not underline a fragment of a previously highlighted term", () => {
  const text = "大伙儿直接打开 Google Antigravity，首词元延迟是指等待第一次输出的时间。\n\n大伙儿这次在 Google Antigravity 中记录首词元延迟。\n\n大伙儿直接记下两组数据。\n\n咱们直接看下一张图。";
  const nodes = inferArticleLayout(parseThemeMarkdown(text), "等待时间");
  const marked = nodes.filter(n => n.kind === "paragraph").flatMap(n => n.inline).filter(n => n.kind === "layoutTerm").map(n => "value" in n ? n.value : "");
  assert.ok(marked.includes("Google Antigravity"));
  assert.ok(marked.includes("首词元延迟"));
  assert.ok(!marked.some(w => ["大伙儿", "直接", "咱们", "延迟"].includes(w)));
});
test("source emphasis spanning a line break stays in one authored span when a template is applied", () => {
  const text = "**这句话用来交代实验条件。\n第二行写的是同一句强调里的限制。**";
  const p = inferArticleLayout(parseThemeMarkdown(text), "");
  assert.deepEqual(p, parseThemeMarkdown(text));
});
test("mixed prose retains authored code and links, while both sides of an emphasized measure comparison use the theme's metric mark",()=>{
  const h=layout("看[记录](https://example.org)，用 `ttft_ms` 存字段。从 **840 毫秒**降到 **420 毫秒**。", "对照");
  for(const word of ["840 毫秒","420 毫秒"])assert.ok(h.includes('linear-gradient')&&h.includes('>'+word+'</span>'));
  assert.ok(h.includes('>ttft_ms</code>'));assert.ok(h.includes('https://example.org'));
});
