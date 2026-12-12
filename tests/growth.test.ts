import test from "node:test";
import assert from "node:assert/strict";
import { GROWTH_STAGES, backfillPublished, buildHeatmapGrid, countArticleChars, growthMilestones, growthStage, growthSummary, weekStreak } from "../src/growth.ts";

const day = 86_400_000;
const monday = (weeksAgo: number): number => new Date(2026, 9, 5 - weeksAgo * 7, 10).getTime();

test("article characters count visible words only, not frontmatter, syntax, images or the material block", () => {
  const markdown = "---\ntags: [a]\n---\n# 标题\n\n## 小节\n\n正文 **重点** 内容。\n\n![图](a.png)\n\n> [!quote]\n> 金句\n\n> [!writex-material]- 素材\n> - 答：不该计入的素材\n";
  assert.equal(countArticleChars(markdown), "标题小节正文重点内容。金句".length);
});

test("growth stages climb with cumulative characters and report the next milestone", () => {
  assert.deepEqual(GROWTH_STAGES.map(stage => stage.name), ["种子", "萌芽", "抽枝", "开花", "结果", "成林"]);
  assert.deepEqual(growthStage(0), { name: "种子", next: "萌芽", remaining: 10_000, progress: 0 });
  const middle = growthStage(30_000);
  assert.equal(middle.name, "萌芽");
  assert.equal(middle.next, "抽枝");
  assert.equal(middle.remaining, 20_000);
  assert.equal(middle.progress, 0.5);
  assert.equal(growthStage(2_000_000).next, "");
  assert.equal(growthStage(2_000_000).progress, 1);
});

test("weekly streak counts consecutive weeks that met the goal, including this week once met", () => {
  const log = [
    { notePath: "a.md", at: monday(3), kind: "sync" as const },
    { notePath: "b.md", at: monday(3) + day, kind: "copy" as const },
    { notePath: "c.md", at: monday(2), kind: "sync" as const },
    { notePath: "d.md", at: monday(2) + day, kind: "sync" as const },
    { notePath: "e.md", at: monday(1), kind: "sync" as const },
    { notePath: "f.md", at: monday(1) + 2 * day, kind: "sync" as const },
    { notePath: "g.md", at: monday(0), kind: "sync" as const },
  ];
  const now = monday(0) + 2 * day;
  assert.deepEqual(weekStreak(log, 2, now), { current: 3, best: 3, achievedWeeks: 3, thisWeekMet: false });
  const met = [...log, { notePath: "h.md", at: now, kind: "sync" as const }];
  assert.deepEqual(weekStreak(met, 2, now), { current: 4, best: 4, achievedWeeks: 4, thisWeekMet: true });
  const broken = log.filter(entry => entry.notePath !== "e.md");
  assert.equal(weekStreak(broken, 2, now).current, 0);
  assert.equal(weekStreak(broken, 2, now).best, 2);
});

test("growth summary and milestones count published articles only and celebrate stage, article count and weekly goal once", () => {
  const before = growthSummary({ "a.md": { chars: 9_000, at: monday(0) } }, 2, monday(0) + day);
  const after = growthSummary({ "a.md": { chars: 9_000, at: monday(0) }, "b.md": { chars: 2_000, at: monday(0) + day } }, 2, monday(0) + day);
  assert.equal(before.articles, 1);
  assert.equal(before.week.count, 1);
  assert.equal(after.chars, 11_000);
  assert.equal(after.stage.name, "萌芽");
  const messages = growthMilestones(before, after);
  assert.ok(messages.some(message => /萌芽/.test(message)));
  assert.ok(messages.some(message => /本周达标/.test(message)));
  assert.deepEqual(growthMilestones(after, after), []);
  const fifth = growthSummary(Object.fromEntries(["a", "b", "c", "d", "e"].map(name => [`${name}.md`, { chars: 100, at: 1 }])), 2, 0);
  const fourth = growthSummary(Object.fromEntries(["a", "b", "c", "d"].map(name => [`${name}.md`, { chars: 100, at: 1 }])), 2, 0);
  assert.ok(growthMilestones(fourth, fifth).some(message => /第 5 篇/.test(message)));
});

test("notes already filed under a 已发布 folder are backfilled with the date in their file name, without touching existing records", () => {
  const existing = { "已发布/2026/b.md": { chars: 50, at: 9 } };
  const result = backfillPublished(existing, [
    { path: "文池/已发布/2026/2026-09-15 WorkBuddy 模型.md", ctime: 5, markdown: "---\nx: 1\n---\n正文十个字正文十个字" },
    { path: "已发布/2026/b.md", ctime: 5, markdown: "不应覆盖" },
    { path: "文池/已发布/2022/没有日期.md", ctime: 7, markdown: "三个字" },
    { path: "文池/1飞机稿/2026-09-20 草稿.md", ctime: 5, markdown: "飞机稿不算" },
    { path: "文池/已发布/URL列表.md", ctime: 5, markdown: "不是文章" },
  ]);
  assert.deepEqual(result, {
    "已发布/2026/b.md": { chars: 50, at: 9 },
    "文池/已发布/2026/2026-09-15 WorkBuddy 模型.md": { chars: 10, at: new Date(2026, 8, 15, 12).getTime() },
    "文池/已发布/2022/没有日期.md": { chars: 3, at: 7 },
  });
});

test("buildHeatmapGrid aggregates published articles by day into a 7-row weekly grid with levels 0..4", () => {
  const now = new Date(2026, 9, 7, 15).getTime(); // Wed Oct 7, 2026
  const oct5 = new Date(2026, 9, 5, 12).getTime(); // Mon Oct 5, 2026
  const oct7 = new Date(2026, 9, 7, 12).getTime(); // Wed Oct 7, 2026
  const grid = buildHeatmapGrid({
    "已发布/2026/2026-10-05 第一篇.md": { chars: 1_200, at: oct5 },
    "已发布/2026/2026-10-07 重磅长文.md": { chars: 6_500, at: oct7 },
  }, 4, now);

  assert.equal(grid.weeks.length, 4);
  assert.equal(grid.weeks[3]?.length, 7);
  assert.equal(grid.activeDays, 2);
  const monCell = grid.weeks[3]![0]!;
  assert.equal(monCell.dateKey, "2026-10-05");
  assert.equal(monCell.articles, 1);
  assert.equal(monCell.level, 1);
  const wedCell = grid.weeks[3]![2]!;
  assert.equal(wedCell.dateKey, "2026-10-07");
  assert.equal(wedCell.articles, 1);
  assert.equal(wedCell.level, 4);
  assert.equal(wedCell.isToday, true);
  const thuCell = grid.weeks[3]![3]!;
  assert.equal(thuCell.isFuture, true);
});
