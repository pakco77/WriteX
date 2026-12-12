import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { planBodyFormatting } from "../src/proseFormatting.ts";

const sample = readFileSync(new URL("./fixtures/editorial-body.md", import.meta.url), "utf8");
test("paired measurements, one intact takeaway, and three parallel steps get portable body formatting", () => {
  const p = planBodyFormatting(sample);
  assert.match(p.markdown, /从 \*\*840 毫秒\*\*降到 \*\*420 毫秒\*\*/);
  assert.match(p.markdown, /。\n\n结论：\*\*缩短的是开头的等待，不是整段生成时间\*\*。/);
  for (const n of ["一", "二", "三"]) assert.ok(p.markdown.includes("- **第" + n + "步**："));
  assert.ok(p.markdown.includes("用 `ttft_ms` 记录"));
  assert.deepEqual(planBodyFormatting(p.markdown).edits, []);
  assert.ok(p.edits.every(e => e.from === e.to));
  assert.equal(p.edits.reduceRight((s, e) => s.slice(0, e.from) + e.text + s.slice(e.to), sample), p.markdown);
});
test("one real contrast gets emphasis, retaining qualifiers, and no quotation or new wording is invented", () => {
  const p = planBodyFormatting("排查记录还在。我怀疑不是模型变慢，而是队列在等。我们保留了原始记录。");
  assert.ok(p.markdown.includes("**我怀疑不是模型变慢，而是队列在等**。"));
  assert.ok(!p.markdown.includes(">"));
  assert.deepEqual(planBodyFormatting("我走到窗边，听见楼下有人说话。").edits, []);
});
test("style the prose beside inline links and code, not the inline objects, numeric dates, or unmatched units", () => {
  const p = planBodyFormatting("看[首轮记录](https://example.test/wait_ms)，把结果写入 request_timeout_ms。用 `limit_ms` 比较，从约 1,200 毫秒降至不到 800 毫秒。");
  assert.ok(p.markdown.includes("[首轮记录](https://example.test/wait_ms)"));
  assert.ok(p.markdown.includes("`request_timeout_ms`"));
  assert.ok(p.markdown.includes("从**约 1,200 毫秒**降至**不到 800 毫秒**"));
  assert.deepEqual(planBodyFormatting(p.markdown).edits, []);
  for (const s of ["设备有 4 GB 内存，运行了 2 秒。", "从 2025 年到 2026 年。", "这次用了 3 秒，下次设置 4 GB。"]) assert.deepEqual(planBodyFormatting(s).edits, []);
});
test("native Markdown, Obsidian blocks and repeated phrases inside protected regions keep their exact bytes", () => {
  const line = "字段 sample_ms 从 20 毫秒降到 10 毫秒。";
  const regions = [
    "---\r\ntitle: " + line + "\r\n---",
    "~~~~js\r\n" + line + "\r\n~~~~",
    "> [!writex-material]\r\n> " + line,
    "| x | y |\r\n| --- | --- |\r\n| " + line + " | 2 |",
    "![图片 sample_ms](图 1.png)", "[[测试#sample_ms|" + line + "]]",
    "<section>\r\n" + line + "\r\n</section>", "%%\r\n\r\n" + line + "\r\n\r\n%%",
    "$$\r\n\r\n" + line + "\r\n\r\n$$", "- [ ] " + line, "[^note]: " + line,
    "    " + line, "==sample_ms== 与 <u>sample_ms</u>。", "*图 01｜" + line + "*",
  ];
  const md = regions.join("\r\n\r\n") + "\r\n\r\n🚦 " + line;
  const p = planBodyFormatting(md);
  assert.ok(p.markdown.endsWith("🚦 字段 `sample_ms` 从 **20 毫秒**降到 **10 毫秒**。"));
  assert.ok(p.markdown.startsWith(regions.join("\r\n\r\n") + "\r\n\r\n"));
  assert.deepEqual(planBodyFormatting(p.markdown).edits, []);
});
test("an isolated marker is not a list and existing emphasis is not nested", () => {
  assert.deepEqual(planBodyFormatting("第一步：这只是文章里的一句例子。").edits, []);
  const p = planBodyFormatting("从 **20 毫秒**降到 10 毫秒。");
  assert.equal(p.markdown, "从 **20 毫秒**降到 **10 毫秒**。");
  assert.deepEqual(planBodyFormatting(p.markdown).edits, []);
});

test("written emphasis is valid native Markdown around Chinese punctuation, percentages and step labels", async () => {
  const { parser, GFM } = await import("@lezer/markdown");
  const input = "比例从40%降到20%。\n\n我们看了记录。我怀疑不是模型变慢，而是队列在等。我们保留了证据。\n\n第一步：采样。\n第二步：复查。";
  const out = planBodyFormatting(input).markdown, strong: string[] = [];
  parser.configure(GFM).parse(out).iterate({ enter(n) { if (n.name === "StrongEmphasis") strong.push(out.slice(n.from + 2, n.to - 2)); } });
  for (const term of ["40%", "20%", "我怀疑不是模型变慢，而是队列在等", "第一步", "第二步"]) assert.ok(strong.includes(term), JSON.stringify(strong));
  assert.deepEqual(planBodyFormatting(out).edits, []);
});
test("a previously bold closing judgment gets breathing room, and a defined term plus a repeated product name only get one native mark", () => {
  const src = "首词元延迟是指收到第一个词元前的等待。\n\n排查这次线上等待以后，团队留下了一条原则：**先量出等待，再动手换模型。**\n\n我把 Google Antigravity 放进了第二组对照实验。\n\n后来又用 Google Antigravity 重跑了测试。\n\n" + "在同一个时间窗口，记录样本的变化。".repeat(55);
  const out = planBodyFormatting(src).markdown;
  assert.ok(out.includes("**首词元延迟**是指"));
  assert.ok(out.includes("原则：\n\n**先量出等待，再动手换模型。**"));
  assert.equal(out.split("**Google Antigravity**").length - 1, 1);
  assert.deepEqual(planBodyFormatting(out).edits, []);
});
