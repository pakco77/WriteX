import assert from "node:assert/strict";
import test from "node:test";
import { needsUpgradeConsent, upgradeBackupName } from "../src/upgradeGate.ts";

test("only users carrying pre-0.8 WriteX data are asked before 0.8 touches anything", () => {
  assert.equal(needsUpgradeConsent(null), false, "全新安装直接用");
  assert.equal(needsUpgradeConsent(undefined), false);
  assert.equal(needsUpgradeConsent({ version: 6, settings: { activeChatAgent: "codex" }, notes: {} }), true, "0.6/0.7 的数据要先确认");
  assert.equal(needsUpgradeConsent({ version: 6, settings: { draftSkillPath: "" }, notes: {} }), false, "已经用过 0.8 的不再问");
  assert.equal(needsUpgradeConsent({ version: 6, settings: {}, upgradeAcceptedVersion: "0.8.4" }), false);
  assert.equal(needsUpgradeConsent("garbage"), false);
});

test("the pre-upgrade backup gets a timestamped name next to data.json", () => {
  assert.equal(upgradeBackupName("0.8.4", new Date(Date.UTC(2026, 9, 9, 3, 4, 5))), "data.backup-before-0.8.4-20261009T030405Z.json");
});

test("the plugin stops before loading any data until the upgrade is confirmed, and backs up data.json first", async () => {
  const { readFile } = await import("node:fs/promises");
  const main = await readFile(new URL("../src/main.ts", import.meta.url), "utf8");
  const onload = main.match(/override async onload\(\): Promise<void> \{[\s\S]*?\n  \}/)?.[0] ?? "";
  assert.ok(onload.indexOf("needsUpgradeConsent") < onload.indexOf("startPlugin"), "确认闸门在启动之前");
  assert.match(onload, /this\.waitForUpgradeConsent\(\);\n      return;/);
  assert.doesNotMatch(onload, /loadState|persist/);
  const accept = main.match(/private async acceptUpgrade\(\)[\s\S]*?\n  \}/)?.[0] ?? "";
  assert.ok(accept.indexOf("adapter.write(backup") < accept.indexOf("startPlugin"), "先备份再启用");
  assert.match(accept, /备份校验失败/);
});
