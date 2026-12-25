# Changelog

All notable changes to **AGY Remote** are documented in this file.

## [v1.3.0] - 2026-12-25

### 中文更新日志

- 新增整会话与子代理 Token 用量聚合接口（`GET /api/conversations/<cid>/usage`）及 4 层用量面板：集中展示当前上下文窗口与缓存命中率、主会话与子代理累计消耗占比、分模型 Token 明细，以及可折叠并点击跳转的子代理用量列表。
- 默认过滤 CLI 轨迹会话（`CORTEX_TRAJECTORY_SOURCE_CLI`）与 `default-cli-project` 项目，覆盖会话列表、项目分组、全部标为已读及后台通知监听，避免命令行后台任务干扰桌面会话看板。
- 含错误的执行过程组与失败工具步骤默认保持折叠（保留错误计数角标与手动展开状态），避免进入或刷新会话时历史错误自动展开影响阅读。
- 将 `ListConversations` 超时放宽至 30 秒，并优化会话注解本地缓存局部回写，减少详情页重复触发全量刷新。

### English highlights

- Added whole-conversation and subagent token usage aggregation (`GET /api/conversations/<cid>/usage`) with a 4-section usage sheet covering the active context window & cache hit rate, main-vs-subagent token split, per-model breakdowns, and a jump-to-session subagent usage list.
- Filtered out CLI trajectory sessions (`CORTEX_TRAJECTORY_SOURCE_CLI`) and `default-cli-project` across conversation lists, project filters, mark-all-read, and background notification watchers.
- Kept failed tool steps and error-containing progress blocks collapsed by default (preserving error count badges and manual expand state) instead of auto-expanding on load or refresh.
- Increased `ListConversations` timeout to 30s and refined in-place annotation cache patching to avoid redundant full refreshes.

### 升级说明 / Upgrade notes

更新电脑端代码后，重新运行 `bash scripts/install.sh`（Windows 使用 `scripts\install.ps1`），然后重启 Antigravity。已有 Android 客户端可继续连接升级后的服务端（APK 同步打包为 `v1.3.0` / `versionCode=4`）。

Update the desktop checkout, rerun the installer, and restart Antigravity. Existing Android clients can keep using the updated sidecar (`v1.3.0` / `versionCode=4` APK is also built for GitHub Releases).

## [v1.2.0] - 2026-12-25

### 中文更新日志

- 会话运行时展开当前进度，回复完成后自动收起。点「过程」即可回看中间消息、思考和工具记录。使用 `update_steps` 的会话还会显示任务清单、状态图标和完成数。
- 工具参数和输出按步骤排列，能确定对应关系时合并显示。点「查看完整内容」按需读取和复制原始记录。来源仍有截断时会明确提示。
- 过程与表格支持全屏阅读。子代理栏默认收起，上翻时缩小输入区，正文与进展使用 14.5px 字号。去掉底部的普通运行提示，保留待确认和急停状态。

### English highlights

- Follow the active turn as it runs. Completed turns fold their progress automatically. Sessions that use `update_steps` show a checklist with status icons and completion counts.
- Review tool calls in order, with results attached when the match is clear. Load and copy longer records on demand. The dashboard flags incomplete source records.
- Read tables and progress full screen. The subagent strip starts collapsed, and scrolling up minimizes the composer. Prompts and stop controls remain available.

### 升级说明 / Upgrade notes

更新电脑端代码后，重新运行 `bash scripts/install.sh`（Windows 使用 `scripts\install.ps1`），然后重启 Antigravity。已有 Android 客户端可继续使用。仅更新 APK 无法启用新功能。

Update the desktop checkout, rerun the installer, and restart Antigravity. Existing Android clients can keep using the updated sidecar. Installing the APK alone does not update the dashboard.

## [v1.1.0] - 2026-12-08

### 中文更新日志

- **新增：手动查询账号额度（合规只读，无自动轮询）**
  - 服务端新增 `GET /api/quota`（纯读缓存，不触发外部命令）与 `POST /api/quota/refresh`（手动触发官方只读命令 `agy usage --json`），内置并发合并（singleflight）与 15 秒刷新冷却防连点；不读取 OAuth 凭据，不消耗 Token。
  - 前端列表页顶部栏新增「账号额度」按钮与底部抽屉，按模型池分组展示 5 小时 / 每周限额剩余进度条及本地时区重置倒计时；支持通过环境变量 `BOARD_AGY_BIN` 自定义 `agy` 路径。
- **优化：移动端顶部栏精简收纳**
  - 将搜索、刷新列表、深浅主题切换及原生 App 服务器设置统一收进 `⋯` 更多功能菜单，顶部右侧仅保留「额度」「⋯」「+ 新建」，解决窄屏挤压与按钮截断问题。
- **新增：手机远程防 `ask_question` 卡死保护（可选 Hook）**
  - 新增 `hooks/ask_guard.py` 并在 `install.sh` / `install.ps1` / `uninstall.sh` 中联动安装与卸载，自动识别手机远程发起的会话，拦截桌面端原生 `ask_question` 弹窗，引导改为纯文本选项回复，避免手机端无法点击弹窗导致队列阻塞。
- **修复与工程改进**
  - 修复 Artifacts 标签栏在移动端的 flex 布局换行问题。
  - 更新 README / README_EN 移动端预览截图与仓库地址；CI 测试矩阵覆盖 Python 3.10 与 3.12。

### English Highlights

- **On-Demand Account Quota Check (No Auto-Polling)**: Added `GET /api/quota` (cache-only) and `POST /api/quota/refresh` powered by official read-only `agy usage --json` with singleflight deduplication and a 15s cooldown (zero OAuth credential access, zero token usage). Added a mobile quota sheet displaying 5-hour & weekly remaining bars and reset countdowns, plus optional `BOARD_AGY_BIN` override.
- **Compact Mobile Topbar Menu**: Consolidated search, refresh, theme toggle, and native server settings into a `⋯` bottom sheet menu so narrow screens keep only Quota, `⋯`, and `+ New` in the topbar.
- **Mobile `ask_question` Deadlock Guard**: Added `hooks/ask_guard.py` (integrated into `install.sh`, `install.ps1`, and `uninstall.sh`) to prevent desktop-only `ask_question` prompts from blocking mobile-controlled sessions.
- **UI, Docs & CI**: Fixed artifact tab pill flex wrapping, added mobile screenshots to README, and aligned CI with Python 3.10 & 3.12.

### 升级说明 / Upgrade Notes

- **桌面端 Sidecar / Hooks**：拉取最新代码后重新运行 `bash scripts/install.sh`（Windows 运行 `scripts\install.ps1`）并重启 Antigravity 桌面端即可生效。
- **Android APK**：本次主要更新集中在服务端、Hooks 与 Web 前端，APK 重新打包为 `agy-remote-v1.1.0.apk`（`versionCode=2`），可直接覆盖安装。

## [v1.0.0] - 2026-12-01

- 首个开源版本发布：包含官方 Sidecar 服务端、零依赖 PWA 前端、Android 原生壳 App、macOS/Linux/Windows 一键安装脚本、远程急停 Hook 与 CI/Release 工作流。
- Initial open-source release of AGY Remote (server, web dashboard, native Android APK, installers, stop hook, and CI/Release workflows).
