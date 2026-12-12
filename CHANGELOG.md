# Changelog

## 1.0.0 - 2026-12-12

- 排版工作室按文章类型和视觉模板选版。六类文章配有十款内置模板，支持段落样式、配色、保存品牌方案和发稿检查。
- 侧栏、工作室、模板缩略图、使用说明、编译预览、图卡和短片预览共用 iPhone 外壳。复制内容、草稿和导出文件不含外壳。
- 从原稿段落制作 SVG / PNG 图卡，支持插入 PNG 到原稿。选页并设置停留时间可导出 MP4 / WebM 竖屏静音短片。排版和导出在本机完成，免配 Agent。
- 复制微信格式与存入草稿箱使用同一篇文章的排版。创建或更新草稿需用户确认。
- 移除 AI 写作、改写、聊天、文风提取和选题分析入口。保留旧版历史数据、本地选题、图片、封面与统计。升级前请备份插件目录。
- 插件启动与本地排版使用配置标记，调用对应服务时读取凭据。

## 0.9.5 - 2026-12-04

- 模板排版可成对突出对照数值、分出结论句、把连续步骤排成列表，并处理带有链接或代码的正文段落。预览中的「写入正文格式」把这些格式写入当前笔记，支持一次撤销。

## 0.9.4 - 2026-12-04

- 选择排版会读取当前编辑器的文章，用主题的题头、章节、关键词与数据样式为原文排版。可用「按模板排版」套用当前款，用「用原稿格式」撤掉推断的排版。预览、复制微信格式和草稿使用本篇的同一版式；笔记正文保留原样。

## 0.9.3 - 2026-12-04

- 公众号排版支持作者用 `<u>术语</u>` 标示下划线、用 `## 结语` 使用主题的收尾章样式。「甲木 · 赤陶科技」采用暖石下划线和 `/// LAST` 章标。排版包可在「管理排版」中导入。

## 0.9.2 - 2026-10-10

- Golds merged into the skeleton: 找金句 picks at most one verbatim, underline-worthy sentence per section and shows it under that section (click to locate it in the note; 卡片 turns it into a quote card; 标题 adds it to the cover's title candidates). Sections without one show 缺金句 with 接一句, which asks the chat for a gold line for that section; the emotion-peak section is flagged on the timeline and the curve until it has one. Edited-away golds disappear; regenerating the skeleton clears stale golds.
- The separate 金句 tab is gone (tabs: 选题 | 写作 · 预览 · 封面). Title candidates from the gold search go to 封面. A 找金句 chip searches by skeleton when it is on, otherwise answers in the chat.

## 0.9.1 - 2026-10-10

- Topic library redesign: portrait cards in a roomy grid (star accent strip, serif title, source and date footer, soft depth and hover lift), segmented filter/sort pills, a large capture field with search, and account positioning plus the link-target article folded into a 「设置定位」 panel. Card buttons are small and short: 继续/开写 · 评级 · 关联 · ⋯; rating details open in a dialog.
- Skeleton is visual and resizable: the core thesis as a highlighted callout, a clickable emotion curve across sections, and a numbered timeline; drag the bar under it to set its height (remembered per vault, double-click to reset), or collapse it.

## 0.9.0 - 2026-10-10

- 写作 is the chat again: the tab opens the note-aware chat (skills, writing style, attachments, selection compare/replace all kept), with a row of the author's most-used commands drawn from 280 past chat messages (不够痛，重写 / 更金一点 / 接通俗解释 / 接金句升华 / 太绕了，精简 / 标题再想想 / 检查通顺). Chips show the short phrase and send a precise instruction; paragraph commands need a selection. The ＋ menu holds 写飞机稿 · 读稿追问 · 配插图 (the v0.8 flow, with a back link), 生成图片 and the five-step outline Q&A.
- Skeleton switch (off by default): turning it on generates a skeleton from the body (core thesis + each section's job) stored only in plugin data — the note body is not touched. While on, every chat turn carries the skeleton; clicking a section focuses the conversation on it and adds 写这一节 / 这节跑题了吗 / 这节该讲什么.
- The writing chat honours the 「API」 choice: turns go to your writing API with recent conversation included (no attachments on that route).
- 封面: 生成副标题 writes three ~100-character candidates (≤120, used as the WeChat digest) with a character counter.
- The header button is now 「传到公众号」 (still drafts only — never publishes or mass-sends).

## 0.8.4 - 2026-10-09

- Upgrade consent for 0.6/0.7 users: Obsidian installs plugin updates as soon as the user clicks Update (plugins may not update themselves), so on the first launch with pre-0.8 data WriteX stops before reading or migrating anything and asks twice — first what changed, then a confirmation that backs up `data.json` next to it (`data.backup-before-<version>-<time>.json`, verified) before enabling. Declining leaves all data untouched, keeps the panel off, and explains how to enable later (command 「WriteX：启用新版」 or the ribbon icon) or return to 0.6.1 manually. Fresh installs and data already used by 0.8 are not asked.

## 0.8.3 - 2026-10-09

- Fix: choosing 「API」 in the AI picker kept saying the API was not configured when it had been set up after the panel was drawn; readiness is now checked at click time.

## 0.8.2 - 2026-10-09

- Writing API (optional): connect your own Claude-compatible relay (Anthropic Messages protocol) with a Base URL, model name and key (stored in Obsidian SecretStorage, sent only to that Base URL). Choose 「API」 in the AI picker to use it for the writing panel (flight draft, reading questions, weave-back, gold check, illustration spots); the chat tab keeps the selected CLI. A 测试 button sends one tiny request. Failures are reported and never fall back to another AI.

## 0.8.1 - 2026-10-09

- WeChat capacity measured: a real draft with 30,105 characters of themed HTML was accepted, so the documented "20,000 characters" does not apply to HTML length. Draft sync now blocks only at the certain 1 MB limit and warns (without blocking) above the measured 30,105 characters; if WeChat rejects with 45002 the self-hosted Relay reports it plainly. Requires the matching Relay update (character check removed, 45002 mapped).

## 0.8.0 - 2026-10-09

- Connections: finds the Codex CLI at its new ChatGPT App location (`Resources/codex-cli/bin/codex`) and the Claude Code CLI bundled with the Claude desktop app; skips the broken npm `claude` stub that only prints "native binary not installed".
- 写作 tab (was 大纲) follows a draft-first workflow: write a flight draft with the selected AI using a writing skill (default `khazix-writer`, embedded verbatim; missing facts are left as「待补」instead of invented), then 读稿追问 asks 3–5 questions anchored on verbatim sentences of the draft, and 织回原文 rewrites only that paragraph with the author's answer (single undo step). The v0.7 Q&A start and outline view remain as secondary entries.
- Style kits: a style prompt plus up to 4 reference images; illustrations (AI picks 2–4 spots, generate one by one, inserted after the paragraph) and covers use the kit, and the Codex route attaches the reference images with `--image`.
- One-click draft: on the self-hosted Relay route, 存到草稿箱 uploads straight away when the preflight is clean and only stops for real decisions (no cover, GIFs, remote images, over-length). Over-length now says how many characters over and offers installed themes that fit. 复制微信格式 copies directly or auto-compresses large static images (e.g. 1–2 MB ChatGPT PNGs) without a choice dialog.
- Growth counts published articles only: mark 已发布 on the 封面 tab (undoable); notes already filed under a `已发布` folder are backfilled with the date in their file name. Drafts, syncs and copies no longer count.
- Gold check works on drafts without outline sections.

## 0.7.2 - 2026-10-05

- AI-generated opening questions: the three fixed starter questions are replaced by questions the selected AI writes for this topic, following the 拆文方法论 path 场景 → 判断 → 读者 (one concrete lived scene, the author's own judgment pushed one 5Why deeper, what the reader should take away). Each answer feeds the next question; 「换一题」 asks from a different angle. The first question needs a click so no quota is spent silently.
- Scene headings with ⓘ: explanatory sentences across 选题 / 大纲 / 金句 / 封面 moved into hover/focus tooltips behind short headings.
- Growth: cumulative reader-visible characters grow a stage (种子 → 萌芽 1万 → 抽枝 5万 → 开花 10万 → 结果 30万 → 成林 100万), with article count and consecutive weeks meeting the weekly goal on the 选题 tab; milestones show a notice after a successful sync or copy.
- AI picker is two-level: the first menu lists the three Agents plus 「模型 ›」 and 「推理强度 ›」, which open their own short menus.

## 0.7.1 - 2026-10-04

- Reasoning effort for every Agent: Claude and WorkBuddy now pass their own `--effort` level (Claude: low–max/ultracode; WorkBuddy: minimal–max) from the panel AI menu or settings; Codex keeps its existing levels. Unsupported levels surface the CLI error instead of switching AI.
- Material now lives in the note: a folded `> [!writex-material]` callout at the end of the article, editable in place and kept in two-way sync with the panel. The theme renderer, preview, rich copy and draft sync all strip it, so it never reaches WeChat.
- Editor decorations after a check: a per-section emotion band (yellow when it drifts from the plan) with a plan/actual label, and dotted “◆ 命题” marks on the sentences that carry the core thesis; marks turn yellow when the thesis has changed since the check. Both can be switched off.
- Cover title overlay: optionally composite the main title on the left of the cover locally, without generating a new image.
- Settings regrouped into 写作配方 / 选题 / 正文与封面 / 公众号账号设置 / 连接与高级 / WriteX云服务, adding per-Agent reasoning effort, default article structure, weekly goal and the decoration toggles; stored fields are unchanged.

## 0.7.0 - 2026-10-04

- Rebuilt the WriteX panel around the writing loop: a settings button that opens the plugin settings, one AI menu (Codex/Claude/WorkBuddy, model, Codex reasoning effort, writing style, web search) and a persistent “存到草稿箱” button; tabs are now 选题 | 大纲 · 金句 · 预览 · 封面, with the original Chat and image gallery kept one click away.
- Added 大纲: three opening questions, an Agent-built outline (core thesis, one of the four existing structures, sections with job, role and a draggable planned emotion curve), per-section material, and a first draft that only fills empty or placeholder sections and never invents missing material.
- Added the journalist: one follow-up question at a time with selectable angles and no question limit, from the opening, any section, or the editor context menu (“让记者追问这里”); answers become section material or can be inserted after the anchored paragraph.
- Added an explicit revision check (actual emotion vs plan, issues, verbatim gold sentences, image suggestions, title and digest candidates) with stale detection, plus 金句 actions: quote card without syntax, rewrites with confirmation, and promotion to title candidates.
- Added 封面: title and subtitle/digest fields and quiet cover generation through Codex or an explicitly chosen OpenAI image key, cropped locally to 2.35:1 with a calmness check.
- Added a weekly goal (default 2, editable) counted from successful draft syncs and rich copies; preview now refreshes manually and exposes theme palettes; the plan-mode switch was removed.

## 0.6.2 - 2026-09-18

- Install Vault Skills in Chat by pasting a GitHub repository URL; a single newly installed Skill is enabled automatically.
- Fixed Skill installs failing under Obsidian's restricted GUI PATH by resolving the Node binary directory before spawning `npx`.
- Added a per-theme usage guide in the theme library: each entry shows the Markdown syntax on the left and a real render from the current theme on the right.
- Added callout syntax for theme rendering: `> [!note]`, `> [!tip]`, `> [!warning]`, and `> [!quote]` produce note, tip, warning, and quote-card blocks; warning callouts share one unified amber treatment across themes, and callouts without a title no longer leave a blank label line.
- Tokenized all seven public themes (`{{tokens.*}}` placeholders with automatic derivation from template literals, render-byte-identical before and after) and added 2–3 official color palettes per theme with a palette dropdown in the theme library; the chosen palette persists per theme in plugin data.

## 0.6.1 - 2026-09-16

- Updated all bundled public themes to their capacity-safe packages. For the representative 3,561-character, 108-paragraph, 12-image article, every theme now stays below the WeChat draft 20,000-code-point and 1 MiB limits.
- Pinned the theme catalog to immutable `v0.6.1-themes.1` Release assets, including each package's version, byte length, and SHA-256.

## 0.6.0 - 2026-09-15

- Added a local account-positioning Markdown reference, independent topic-analysis Agent/model preference, explicit five-star analysis with detail and provenance, stale-rating status, rating filters, and user decisions/corrections.
- Preserved explicit Agent model choices outside a refreshed catalog; Codex reads its local app-server model list and WorkBuddy reads only CLI-advertised model values.
- Switched WorkBuddy no-tool writing-style extraction to its existing stream-json response path to avoid aggregate JSON output truncation.

## 0.5.9 - 2026-09-05

- Kept WeChat's 20,000-code-point and 1 MiB draft limits, added shared safe inline-CSS compression, accurate final-HTML metering, a previewable compact layout, and a direct rich-copy fallback for oversized drafts or animated GIFs.
- Added explicit topic-to-article association, confirmed native new-note creation, and reusable article opening without overwriting an existing Chat draft.
- Made outline flow use current local material plus bounded title-matched related notes, and added an opt-in Codex native web-search setting with actual completed-search disclosure.

## 0.5.8 - 2026-08-30

- Added one confirmed, Vault-local “我的文风” profile: explicit representative-work selection, per-note toggle, separate prompt context and compact message snapshot; export to a local Skill only after confirmation and never overwrite a manually changed export.
- Moved the local topic inbox into a reusable editor-tab page with created-time groups, local search, explicit target-note routing, and no automatic send or draft creation.
- Replaced direct selection replacement with a local before/after comparison modal and bounded text diff; only an explicit apply invokes the existing guarded editor replacement.
- Migrated persisted data from schema 5 to 6 without changing existing notes, topics, feedback, attachment, Relay, Cloud, or WeChat-cache records.

All notable public changes to WriteX are documented here.

## 0.5.7 - 2026-08-18

- Added GPT-style Chat attachments: choose files with the paperclip, drag them into the composer, or paste files from the clipboard.
- Added removable pending-attachment chips and attachment cards in the conversation history, including image thumbnails and honest missing-file states.
- Keeps attachments local to the current Vault and stages them only when sent; the writing prompt exposes only the files explicitly attached for that message.
- Passes explicitly attached, signature-validated images to Codex through native `--image` input while keeping the Chat turn read-only and bounded.
- Added attachment count, per-file, total-size, and empty-file validation before any Vault write.

## 0.5.6 - 2026-08-18

- Made blocking image errors actionable: the preflight identifies the article image number, source, and a preview or explicit unavailable-image fallback before any external draft action.
- Added a local gallery image check that marks unreadable, missing, or malformed images with a red border.
- Made CopyPlan show problematic images and safely exclude only unrecoverable images from the copied HTML without changing the Markdown note or original image files.

## 0.5.5 - 2026-08-15

- Removed the redundant plugin-name settings heading and use Obsidian's HTML sanitizer before appending validated theme previews.

## 0.5.4 - 2026-08-15

- Replaced directory-review-incompatible settings heading, HTML insertion, and textarea sizing shortcuts with Obsidian-supported UI APIs.
- Added an English README overview that states the native-note, Agent, and WeChat-drafts-only boundaries.

## 0.5.3 - 2026-08-15

- Changed the public Obsidian plugin ID and package name to `writex`.
- Added a one-time, copy-only migration from `obsidian-agent/data.json` when the new plugin has no data of its own.
- Preserved every established SecretStorage key and the legacy view type so credentials and workspace layout remain continuous.
- Refused to load the new plugin while the legacy plugin remains enabled, preventing two WriteX runtimes from owning the same views and data flow.
- Kept the legacy plugin directory and data untouched for recovery; no automatic deletion or enablement-file rewrite occurs.
- Added explicit Cloud credential-lifecycle controls: recoverable local disconnect, service-side current-device revocation, and connection/AppSecret deletion with clear destructive confirmation and no credential in a URL.
- Raised the minimum Obsidian version to `1.11.4`, the first version that exposes the SecretStorage API used during startup.
- Replaced the README's usage-heavy “30-second start” with a truthful 30-second installation path and a four-line product summary.
- Moved WorkBuddy/CodeBuddy setup guidance into the plugin's AI settings and organized repository policy documents under `.github/` and `docs/`.
- Added wide visual guides for the three-step installation path and four creator scenarios, with collapsed text alternatives retained for accessibility and search.
- Tightened the public hook to “AI 强化原创”, added a light real-UI overview of Obsidian + Chat, the image gallery and phone preview, and made the README's Agent, Skill, history, topic and WeChat delivery capabilities explicit.
- Passed the selected Vault Skill instruction into Codex image turns instead of only recording the Skill snapshot.

## 0.5.2 - 2026-08-15

- Added a resumable anonymous Write Cloud test route with a one-time 8-credit grant after the first eligible Official Account verification.
- Added explicit quote, reserve, settle, release, and unknown-result safeguards before draft synchronization.
- Made draft routing title-aware: body changes update the bound draft, while a changed synchronized title creates a new draft.
- Grouped settings into AI, Official Account, and Write Cloud sections; groups are closed by default.
- Enabled comments by default while retaining final user control.
- Completed real local WorkBuddy/CodeBuddy CLI new-session, resume, stop, and installed-UI response verification.
- Reworked the public README around original writing, a 30-second start, real use cases, data safety, and privacy boundaries.

## 0.5.1

- Preserved the self-hosted Relay as the default 0-credit route while preparing the optional hosted trial.

## 0.5.0

- Added the local topic library and creator-loop refinements.

## 0.4.0

- Added deterministic theme packages shared by preview, clipboard copy, and draft synchronization.

## 0.3.0

- Added separate Codex, Claude, and WorkBuddy Agent adapters, persisted conversations, local Skill selection, and safer image/copy handling.

## 0.2.0

- Added explicit create/update synchronization to a WeChat Official Account draft through a user-owned Relay.

## 0.1.0

- Added the native Obsidian writing workspace, Agent Chat, image gallery, phone preview, and rich copy.
