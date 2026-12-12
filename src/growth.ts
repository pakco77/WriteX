import { deliveryWeek, removeMaterialCallouts, startOfWeek } from "./articleFlow.ts";
import type { DeliveryLogEntry } from "./types.ts";

// 成长机制：累计字数长出阶段，篇数里程碑，每周目标连续达标。全部由本地记录计算，不调用 AI。

export const GROWTH_STAGES: ReadonlyArray<{ name: string; chars: number }> = [
  { name: "种子", chars: 0 },
  { name: "萌芽", chars: 10_000 },
  { name: "抽枝", chars: 50_000 },
  { name: "开花", chars: 100_000 },
  { name: "结果", chars: 300_000 },
  { name: "成林", chars: 1_000_000 },
];

const ARTICLE_MILESTONES = [1, 5, 10, 20, 50, 100, 200, 500];

// 只有真正发表过的文章才算：作者点「已发布」，或笔记已经归进「已发布」文件夹。飞机稿、存草稿、复制都不算。
export type PublishedArticles = Record<string, { chars: number; at: number }>;

export const publishedLog = (articles: PublishedArticles): DeliveryLogEntry[] =>
  Object.entries(articles).map(([notePath, item]) => ({ notePath, at: item.at, kind: "published" }));

// 只数读者能看到的字：去掉 frontmatter、WriteX 素材区块、图片、Markdown 符号和空白。
export function countArticleChars(markdown: string): number {
  const text = removeMaterialCallouts(markdown.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, ""))
    .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[![a-z-]+\][+-]?/gi, "")
    .replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d+\.)\s*/gm, "")
    .replace(/[*_~`|]/g, "")
    .replace(/\s+/g, "");
  return [...text].length;
}

export function growthStage(chars: number): { name: string; next: string; remaining: number; progress: number } {
  let index = 0;
  for (let position = 0; position < GROWTH_STAGES.length; position += 1) if (chars >= GROWTH_STAGES[position]!.chars) index = position;
  const current = GROWTH_STAGES[index]!;
  const next = GROWTH_STAGES[index + 1];
  if (!next) return { name: current.name, next: "", remaining: 0, progress: 1 };
  return { name: current.name, next: next.name, remaining: next.chars - chars, progress: (chars - current.chars) / (next.chars - current.chars) };
}

export function weekStreak(log: DeliveryLogEntry[], goal: number, now: number): { current: number; best: number; achievedWeeks: number; thisWeekMet: boolean } {
  const weeks = new Map<number, Set<string>>();
  for (const entry of log) {
    const week = startOfWeek(entry.at);
    if (!weeks.has(week)) weeks.set(week, new Set());
    weeks.get(week)!.add(entry.notePath);
  }
  const met = (week: number): boolean => (weeks.get(week)?.size ?? 0) >= goal;
  const thisWeek = startOfWeek(now);
  const previous = (week: number): number => startOfWeek(week - 3 * 86_400_000);
  const thisWeekMet = met(thisWeek);
  let current = 0;
  for (let week = thisWeekMet ? thisWeek : previous(thisWeek); met(week); week = previous(week)) current += 1;
  let best = 0;
  let run = 0;
  const earliest = Math.min(thisWeek, ...weeks.keys());
  const ordered: number[] = [];
  for (let week = thisWeek; week >= earliest; week = previous(week)) ordered.unshift(week);
  for (const week of ordered) { run = met(week) ? run + 1 : 0; best = Math.max(best, run); }
  return { current, best, achievedWeeks: ordered.filter(met).length, thisWeekMet };
}

export interface GrowthSummary {
  articles: number;
  chars: number;
  stage: ReturnType<typeof growthStage>;
  week: ReturnType<typeof deliveryWeek>;
  streak: ReturnType<typeof weekStreak>;
}

export function growthSummary(articles: PublishedArticles, goal: number, now: number): GrowthSummary {
  const chars = Object.values(articles).reduce((sum, article) => sum + article.chars, 0);
  const log = publishedLog(articles);
  return { articles: Object.keys(articles).length, chars, stage: growthStage(chars), week: deliveryWeek(log, now), streak: weekStreak(log, goal, now) };
}

export const formatChars = (chars: number): string => chars >= 10_000 ? `${(chars / 10_000).toFixed(chars >= 100_000 ? 0 : 1)} 万字` : `${chars.toLocaleString()} 字`;

export function growthMilestones(before: GrowthSummary, after: GrowthSummary): string[] {
  const messages: string[] = [];
  if (after.stage.name !== before.stage.name) messages.push(`累计 ${formatChars(after.chars)}，长到「${after.stage.name}」了`);
  for (const milestone of ARTICLE_MILESTONES) if (before.articles < milestone && after.articles >= milestone) messages.push(`写完第 ${milestone} 篇`);
  if (!before.streak.thisWeekMet && after.streak.thisWeekMet) messages.push(`本周达标 · 连续 ${after.streak.current} 周`);
  return messages;
}

// 作者习惯把发表过的文章挪进「已发布/年份/」：按文件名开头的日期补进统计，没有日期用创建时间。
// 直接放在「已发布」根下又没日期的（如 URL 列表）不算文章。已有记录不覆盖。
  // ponytail: 在「已发布」文件夹里点了「撤销已发布」，下次启动会被补回来；真有需要再加忽略名单。
export function backfillPublished(existing: PublishedArticles, notes: Array<{ path: string; ctime: number; markdown: string }>): PublishedArticles {
  const result = { ...existing };
  for (const note of notes) {
    const parts = note.path.split("/");
    const name = parts.at(-1) ?? "";
    const folder = parts.lastIndexOf("已发布");
    if (folder < 0 || result[note.path]) continue;
    const date = name.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!date && folder === parts.length - 2) continue;
    const at = date ? new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]), 12).getTime() : note.ctime;
    result[note.path] = { chars: countArticleChars(note.markdown), at };
  }
  return result;
}

export interface HeatmapCell {
  dateKey: string;
  at: number;
  articles: number;
  chars: number;
  level: 0 | 1 | 2 | 3 | 4;
  titles: string[];
  isToday: boolean;
  isFuture: boolean;
}

export function buildHeatmapGrid(
  articles: PublishedArticles,
  weeksCount = 24,
  now = Date.now(),
): { weeks: HeatmapCell[][]; monthLabels: Array<{ weekIndex: number; label: string }>; activeDays: number } {
  const todayDate = new Date(now);
  const todayStart = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate()).getTime();
  const thisMonday = startOfWeek(todayStart);
  const firstMonday = thisMonday - (weeksCount - 1) * 7 * 86_400_000;

  const byDay = new Map<string, { articles: number; chars: number; titles: string[] }>();
  const toKey = (ts: number): string => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  for (const [notePath, item] of Object.entries(articles)) {
    const key = toKey(item.at);
    const title = notePath.split("/").pop()?.replace(/\.md$/i, "") ?? notePath;
    const entry = byDay.get(key) ?? { articles: 0, chars: 0, titles: [] };
    entry.articles += 1;
    entry.chars += item.chars;
    entry.titles.push(title);
    byDay.set(key, entry);
  }

  const weeks: HeatmapCell[][] = [];
  const monthLabels: Array<{ weekIndex: number; label: string }> = [];
  let lastMonth = -1;
  let activeDays = 0;

  for (let w = 0; w < weeksCount; w += 1) {
    const weekStart = firstMonday + w * 7 * 86_400_000;
    const cells: HeatmapCell[] = [];
    for (let d = 0; d < 7; d += 1) {
      const cellTime = weekStart + d * 86_400_000;
      const cellDate = new Date(cellTime);
      const key = toKey(cellTime);
      const record = byDay.get(key);
      const count = record?.articles ?? 0;
      const chars = record?.chars ?? 0;
      if (count > 0 && cellTime <= todayStart) activeDays += 1;
      const level: 0 | 1 | 2 | 3 | 4 = count === 0
        ? 0
        : chars >= 6_000 || count >= 3
          ? 4
          : chars >= 3_500 || count >= 2
            ? 3
            : chars >= 1_500
              ? 2
              : 1;
      if (d === 0) {
        const m = cellDate.getMonth();
        if (m !== lastMonth) {
          monthLabels.push({ weekIndex: w, label: `${m + 1}月` });
          lastMonth = m;
        }
      }
      cells.push({
        dateKey: key,
        at: cellTime,
        articles: count,
        chars,
        level,
        titles: record?.titles ?? [],
        isToday: cellTime === todayStart,
        isFuture: cellTime > todayStart,
      });
    }
    weeks.push(cells);
  }

  return { weeks, monthLabels, activeDays };
}
