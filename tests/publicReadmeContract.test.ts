import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");

test("README points to the matching public release and explains installation, migration and local export", async () => {
  const { version, minAppVersion } = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  assert.match(readme, /## English/);
  assert.match(readme, /create or update WeChat drafts only/);
  assert.ok(readme.includes(`(https://github.com/pakco77/WriteX/releases/tag/${version})`));
  assert.ok(readme.includes(minAppVersion));
  assert.ok(readme.includes("(https://community.obsidian.md/plugins/writex)"));
  assert.match(readme, /`main\.js`、`manifest\.json` 和 `styles\.css`/);
  for (const term of [
    "文章类型", "视觉模板", "排版工作室", "复制微信格式", "插入正文", "SVG", "PNG", "MP4", "WebM",
    "选题", "统计", "SecretStorage", "data.json", "obsidian-agent", "快捷键",
  ]) assert.ok(readme.includes(term), term);
  assert.doesNotMatch(readme, /本地体验版|本地构建|本地版|## AI 强化原创|文字创作与图片生成|在 Chat 中生成图片/);
});

test("README includes the studio and both export previews as readable PNG screenshots", async () => {
  for (const view of ["studio", "card", "video"]) {
    const path = `docs/images/writex-${view}.png`;
    assert.ok(readme.includes(`(${path})`), path);
    const bytes = await readFile(new URL(`../${path}`, import.meta.url));
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(bytes.readUInt32BE(16) >= 800);
    assert.ok(bytes.readUInt32BE(20) >= 600);
  }
});

test("legacy public infographics are real wide PNG assets", async () => {
  for (const name of [
    "writex-product-overview-v2.png",
    "writex-install-30s-v1.png",
    "writex-use-cases-v1.png",
  ]) {
    const bytes = await readFile(new URL(`../docs/images/${name}`, import.meta.url));
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(bytes.readUInt32BE(16) >= 1600);
    assert.ok(bytes.readUInt32BE(20) >= 900);
  }
});
