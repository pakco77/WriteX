import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { DEFAULT_SETTINGS, migratePersistedData } from "../src/types.ts";

const source = (file: string) => readFile(new URL(`../src/${file}.ts`, import.meta.url), "utf8");

test("the command palette and editor route to layout and native formatting, not a writer", async () => {
  const main = await source("main");
  const start = main.match(/private async startPlugin\(\)[\s\S]*?\n  \}/)?.[0] ?? "";
  assert.match(start, /打开排版工作室[\s\S]*?openStudio\(/);
  assert.match(start, /open-topic-library/);
  for (const view of ["AgentView", "TopicLibraryView"]) {
    assert.match(main, new RegExp(String.raw`await this\.app\.workspace\.revealLeaf\(leaf\);\s+const view = leaf\.view instanceof ${view}`), `wait for deferred ${view}`);
  }
  assert.match(start, /quote-card/);
  assert.doesNotMatch(start, /send-selection-to-chat|journalist-here|syncSelection|articleDecorations|refreshDiscoveredModels|discoverSkills|chatRuntime/);
  assert.doesNotMatch(main, /runWritingApi|runArticlePrompt|setWritingApiKey|extractWritingStyle|analyzeTopic|openConversation|WRITING_API_KEY_ID/);
});

test("topic library creates or opens Markdown locally and the cover uses author text", async () => {
  const [topics, bench] = await Promise.all([source("topicLibraryView"), source("workbench")]);
  assert.doesNotMatch(topics, /continueTopicToChat|analyzeTopic|TopicRatingModal|选题评级/);
  assert.match(topics, /createTopicArticle[\s\S]*?openFile\(file\)/);
  assert.match(topics, /associateTopicArticle/);
  assert.match(bench, /renderHome\(container\)/);
  assert.match(bench, /renderStats\(container\)/);
  assert.match(bench, /generateImageWithAgent/);
  assert.match(bench, /generateImageWithOpenAI/);
  assert.match(bench, /setNoteFrontmatter\(path, \{ digest:/);
  assert.doesNotMatch(bench, /runArticlePrompt|generateSubtitles|buildOutlinePrompt|generateSkeleton|writeMaterialBlock|startJournalist|generateSubtitle/);
});

test("settings and upgrade explain layout, retaining opt-in media and draft controls", async () => {
  const [main, upgrade] = await Promise.all([source("main"), source("upgradeModal")]);
  const settings = main.slice(main.indexOf("class AgentSettingTab"));
  assert.doesNotMatch(settings, /写作 API|选题分析|写作配方|我的文风|refreshDiscoveredModels|workBuddyCliPath\(/);
  for (const label of ["每周目标", "OpenAI 图片 API Key", "同步路线", "Relay Key", "WriteX云服务"]) assert.ok(settings.includes(label), label);
  assert.match(upgrade, /排版工作室/);
  assert.doesNotMatch(upgrade, /写作」就是对话|飞机稿|骨架|Claude 兼容|回到 0\.6\.1/);
});

test("retiring text actions leaves legacy notes, messages and agent preferences recoverable", () => {
  const messages = [{ id: "m", content: "保留旧资料", role: "user", kind: "text", createdAt: 1 }];
  const state = migratePersistedData({
    version: 6,
    settings: { ...DEFAULT_SETTINGS, activeChatAgent: "claude", writingApiModel: "author-model" },
    notes: { "示例.md": { themeId: "zen", assets: [], messages } },
    topics: [{ id: "t", title: "主题", content: "素材", createdAt: 1, updatedAt: 1, sourceKind: "manual" }],
  });
  assert.deepEqual(state.notes["示例.md"].messages, messages);
  assert.equal(state.notes["示例.md"].themeId, "zen");
  assert.equal(state.settings.activeChatAgent, "claude");
  assert.equal(state.settings.writingApiModel, "author-model");
  assert.equal(state.topics[0]?.title, "主题");
});

test("authors can use an existing cover without a provider and overlays never replace existing image files", async () => {
  const [main, bench] = await Promise.all([source("main"), source("workbench")]);
  const choose = bench.match(/private async chooseLocalCover[\s\S]*?\n  \}/)?.[0] ?? "";
  assert.match(bench, /new VaultImageSuggestModal\(this\.plugin/);
  assert.match(choose, /"write-wechat-cover": file\.path/);
  assert.match(choose, /coverOverlay = false/);
  assert.doesNotMatch(choose, /generateImage|cropCover|writeCoverCrop|requestUrl/);
  const save = main.match(/async writeCoverCrop[\s\S]*?\n  \}/)?.[0] ?? "";
  assert.match(save, /getAvailablePathForAttachment/);
  assert.match(save, /createBinary/);
  assert.doesNotMatch(save, /modifyBinary/);
});
