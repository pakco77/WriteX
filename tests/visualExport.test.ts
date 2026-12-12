import assert from "node:assert/strict";
import test from "node:test";
import {
  cardPages, cardSvg, downloadName, recordingFormat, videoDuration, type VisualPage,
} from "../src/visualExportCards.ts";

const metric = (value: string, size: number): number => Array.from(value).length * size;
const example = `---
title: 纸上风景
private: 密钥
---
# 纸上风景

在 **北京** 读 [书](https://example.org)。

![[附件/原图.jpg]]

## 午后
> [!quote]
> 阳光把书页分成两半。

\`\`\`js
console.log('隐藏代码')
\`\`\`

- 重新打开书。
- 看完这一页。

> [!writex-material]-
> 私人素材`;

test("分享卡使用章节或文章标题，剥离元数据、代码、图片、素材与链接地址", () => {
  assert.deepEqual(cardPages(example, "草稿"), [
    { title: "纸上风景", body: "在 北京 读 书。" },
    { title: "午后", body: "阳光把书页分成两半。" },
    { title: "午后", body: "重新打开书。" },
    { title: "午后", body: "看完这一页。" },
  ]);
  assert.deepEqual(cardPages("![](img.png)\n\n> [!writex-material]\n> 私藏", "内部"), []);
  assert.deepEqual(cardPages("正文内容", "文件名"), [{title:"文件名",body:"正文内容"}]);
  assert.deepEqual(cardPages("## 翻页\n~~~html\n代码\n~~~\n\n正文", "文件名"), [{title:"翻页",body:"正文"}]);
});

test("中文长段按句分页，保留数字、表情和原稿顺序", () => {
  const body = "每次计时从 840 毫秒到 420 毫秒。👩🏻‍💻记录结果。".repeat(21);
  const pages = cardPages(body, "实验");
  assert.ok(pages.length > 2);
  assert.equal(pages.map(p => p.body).join(""), body);
  for (const page of pages) {
    assert.match(page.body, /。$/);
    const svg = cardSvg(page, "svg", "#046750", 1, pages.length, metric);
    assert.match(svg, /width="1080" height="1440"/);
  }
  assert.throws(() => cardPages("字".repeat(500_000), "标题"), /过长/);
});

test("用户输入只作为纯文本写入 SVG，视频卡使用竖屏比例，溢出不裁字", () => {
  const page: VisualPage = { title: "A&B", body: '<script>alert(1)</script>\n他说“原文”。' };
  const svg = cardSvg(page, "video", 'red"/><script>', 2, 4, metric);
  assert.match(svg, /width="1080" height="1920"/);
  assert.doesNotMatch(svg, /<script>|onload=|<foreignObject/);
  assert.match(svg, /A&amp;B/);
  assert.match(svg, /&lt;script&gt;/);
  assert.match(svg, /他说“原文”。/);
  assert.throws(() => cardSvg({...page, body:"字".repeat(600)}, "svg", "#774411", 1, 1, metric), /超出/);
  assert.throws(() => cardSvg({...page, body:" "}, "svg", "#774411", 1, 1, metric), /正文/);
});

test("导出遵守媒体格式、时长和文件名限制", () => {
  assert.equal(recordingFormat(m => m.startsWith("video/webm"))?.extension, "webm");
  assert.equal(recordingFormat(() => true)?.extension, "mp4");
  assert.equal(recordingFormat(() => false), undefined);
  assert.equal(videoDuration(5, 4), 20);
  assert.throws(() => videoDuration(0, 4), /选择/);
  assert.throws(() => videoDuration(41, 3), /120/);
  assert.throws(() => videoDuration(1, NaN), /时长/);
  assert.doesNotMatch(downloadName("../测试?*<>:\u0000/文章", "mp4"), /[?*<>:/\u0000]/);
  assert.match(downloadName("测试", "svg", 3), /03\.svg$/);
});

test("行首避开中文标点，保护词组和技术字段，私密批注与原图路径不进卡片", () => {
  const svg = cardSvg({title:"试验", body:"丰富的使用案例与实验结论。测试字段 speed_ms。"}, "video", "#12744e", 1, 1, metric);
  assert.match(svg, /结论。/);
  assert.match(svg, /speed_ms/);
  const pages = cardPages(`%%批注%%
## 方法
正文
<img src="file:///private/file.png">

  > [!writex-material]
  > 资料`, "文件名");
  assert.deepEqual(pages, [{ title: "方法", body: "正文" }]);
});

test("卡片数字与单位不跨行", () => {
  const svg = cardSvg({title:"实验", body:"今天的结果是 420 毫秒。"}, "video", "#12864a", 1, 1, metric);
  assert.match(svg, /420 毫秒/);
});
