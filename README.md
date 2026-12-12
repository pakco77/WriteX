# WriteX · 公众号排版工作室

在 Obsidian 里写 Markdown 原稿，选模板、调段落、看手机预览。文章可以复制到微信公众号编辑器，文中的段落可以做成图卡或竖屏短片。排版、图卡和短片在本机完成，免配 Agent 和 API Key。

[下载 WriteX 1.0.0](https://github.com/pakco77/WriteX/releases/tag/1.0.0) · [Obsidian 社区页面](https://community.obsidian.md/plugins/writex) · [安装与升级](#安装与升级) · [English](#english)

![排版工作室：左栏选择「技术教程 → 工坊手册」，中间预览原稿，右栏将首段标为重点](docs/images/writex-studio.png)

## 给一篇笔记排版

1. 打开一篇笔记，在右侧 WriteX 面板点击「排版工作室」，或在命令面板运行「WriteX：打开排版工作室」。
2. 按 **文章类型 → 视觉模板** 选版。写教程试试「技术教程 → 工坊手册」，做资讯汇总可选「资讯与清单 → 晨间简报」。六类文章配有十款内置模板，扩展模板带下载标识。
3. 在 iPhone 预览中点选段落，选「重点」「引用」「提示」「正文」或「小标题」。选「跟随模板」可清除该段的手动样式。点「保存方案」可将模板、色板与排版模式用于下一篇文章。
4. 「发稿检查」提示缺图或外部图片时，点击提示定位原文。点「复制微信格式」，在公众号编辑器中粘贴并核对图文与外链。连接公众号后可选「存入草稿箱」，核对目标账号、内容、费用和创建或更新操作后确认。

**原稿与排版分开。** 切换模板、配色和段落样式保留笔记原文。「原稿格式」关闭模板的分段与强调推断，保留手动段落样式。需要把分段、强调、行内代码与列表写回 Markdown 时，使用侧栏的「写入正文格式」，支持编辑器撤销。

侧栏提供选题、排版、图片、封面和统计。可以在侧栏换模板、选封面、复制微信格式。iPhone 外壳用于排版预览，复制内容、公众号草稿和导出文件不含外壳。

## 把段落做成图卡或短片

| SVG 图卡 | 转视频 |
| --- | --- |
| ![摘录分享卡：选择原稿段落，编辑卡片标题与正文](docs/images/writex-card.png) | ![文字卡短片：选页、设置停留时间与播放预览](docs/images/writex-video.png) |
| 选择段落，编辑卡片标题与正文，导出 1080 × 1440 的 SVG 或 PNG。编辑卡片保留原稿；「插入正文」保存 PNG 并在光标处写入图片引用。 | 勾选段落，设置每页停留 3 至 15 秒，点「播放预览」。导出 720 × 1280 的竖屏静音文字短片。输出格式取决于设备编码器：MP4（H.264）或 WebM。 |

图卡和短片按原文顺序分页，跳过图片、代码块和素材区。文件保存在当前库的附件目录中，重名时使用新文件名。导出视频时保持窗口在前台。单条视频上限为 120 秒、64 MB。

## 安装与升级

需要 **Obsidian 桌面版 1.11.4 或更新版本**。在「设置 → 第三方插件」中查看 WriteX 的可用版本。需要手动安装 1.0.0 时：

1. 升级前停用 WriteX，备份插件目录。新用户在库中创建 `.obsidian/plugins/writex/` 目录。
2. 从 [WriteX 1.0.0 的 Assets](https://github.com/pakco77/WriteX/releases/tag/1.0.0) 下载 `main.js`、`manifest.json` 和 `styles.css`，将这三个文件放入 `<Vault>/.obsidian/plugins/writex/`。保留已有的 `data.json`、主题目录和笔记。
3. 在「设置 → 第三方插件」启用 WriteX。遇到升级提示时，选择「继续 → 确认启用」。插件会在插件目录中备份数据。选择「暂不升级」后，可通过命令「WriteX：启用新版」恢复升级。

**从旧版升级：** 1.0.0 移除 AI 写作、改写、聊天、文风提取和选题分析入口。旧版聊天记录保留在本地数据中，工作室没有聊天界面。

**从旧插件 ID 迁移：** 停用 `obsidian-agent`，保留旧目录，启用 `writex`。新插件目录缺少 `data.json` 时，WriteX 会复制旧数据。请在 Obsidian 设置中为新命令绑定原自定义快捷键。

## 连接与隐私

- 自建 Relay 消耗 0 WriteX 积分，AppID / AppSecret 留在 Relay。Write Cloud 是可选的托管服务。用户选择连接方式，确认创建或更新草稿。发布和群发由作者在公众号后台操作。
- Relay Key、图片 API Key 和 Write Cloud 设备凭据使用 Obsidian SecretStorage。模板下载、外部图片、图片 API 和草稿同步涉及网络访问。
- 生成图片与编译排版包是可选功能，可能使用第三方服务并产生费用。详见[隐私说明](docs/PRIVACY.md)和[公开仓库边界](docs/PUBLIC_BOUNDARY.md)。

## English

WriteX is a layout studio for WeChat Official Account authors using Obsidian Desktop. Write in native Markdown, choose a template by article type, and click a paragraph in the phone preview to style it. Save a brand preset for your next article. Copy the layout into the WeChat editor, or connect an account to create or update WeChat drafts only. The author controls publication.

Layout, SVG and PNG cards, and silent portrait videos (MP4 or WebM) run on your device without a model or API key. Image generation and template compilation are optional integrations. See [Privacy](docs/PRIVACY.md) for network and storage details.

**Install or upgrade:** Use Obsidian Desktop 1.11.4 or later. For manual installation, disable WriteX and back up its folder. Copy `main.js`, `manifest.json` and `styles.css` from the [1.0.0 release](https://github.com/pakco77/WriteX/releases/tag/1.0.0) into `<Vault>/.obsidian/plugins/writex/`. Keep `data.json`. Enable WriteX in Community plugins and follow any upgrade prompt. Version 1.0.0 removes AI writing and chat tools but retains legacy chat data on disk. If migrating from `obsidian-agent`, disable the old plugin, keep its folder and rebind custom hotkeys.

## 开发

```bash
npm ci
npm run check
```

插件源码采用 AGPL-3.0-only。[内置模板与许可证](NOTICE.md) · [扩展模板库](https://github.com/pakco77/writex-theme-packs) · [参与贡献](.github/CONTRIBUTING.md) · [安全报告](.github/SECURITY.md) · [发布清单](docs/RELEASING.md) · [商标说明](docs/TRADEMARKS.md)
