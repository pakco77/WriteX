// 升级确认：Obsidian 规定插件不能自己更新，用户点「更新」后新代码已经装上。
// 所以 0.8 第一次启动时，如果发现是 0.6/0.7 留下的数据，先停在两步确认，确认前不读写、不迁移任何数据。

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function needsUpgradeConsent(raw: unknown): boolean {
  if (!isRecord(raw)) return false; // 全新安装：没有旧数据，直接用新版
  if (typeof raw.upgradeAcceptedVersion === "string") return false;
  const settings = isRecord(raw.settings) ? raw.settings : {};
  // draftSkillPath 是 0.8 才有的设置；存在说明这份数据已经被 0.8 用过。
  return !("draftSkillPath" in settings);
}

export function upgradeBackupName(version: string, now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `data.backup-before-${version}-${stamp}.json`;
}
