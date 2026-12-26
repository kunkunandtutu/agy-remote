# Changelog

All notable changes to **AGY Remote** are documented in this file.

## [v1.4.0] - 2026-12-26

### 中文更新日志

- **大图上传前客户端自动压缩（Web & Android 分享）**：手机选图或系统分享大尺寸栅格图片（高清照片、长截图）时，在客户端按长边与像素上限自动降采样、校正 EXIF 方向并压缩为 JPEG 后再跨网上传（小图、GIF/动图及压缩后未显著减小的文件保留原文件直传）；Android 端采用单画布矩阵一步合成并即时回收原图位图，Web 端复用本地预览 URL 并及时释放临时 Canvas 缓冲。
- **HTTP 传输压缩、静态 `304` 校验与首屏并行加载**：服务端启用标准库 JSON `gzip` 压缩与静态资源内存预压、`ETag` / `304 Not Modified` 响应；前端补齐 `process.js` `modulepreload` 与首屏路由数据并行预取，减少跨组网和移动网络下的串行往返轮次与下行流量。
- **服务端增量解析与热路径缓存加速**：
  - `_parse_transcript_items` 引入冻结边界偏移增量缓存与 `transcript_full.jsonl` 按需懒反序列化，消除长会话流式刷新时的全文件重复解析。
  - 会话详情热路径优先复用内存注解缓存与本地 SQLite 实时运行态，避免每次刷新同步等待 `GetConversation` RPC；收敛围观运行中会话时对 `read_state.json` 的高频重复写盘。
  - 新增项目配置目录缓存、冷空闲历史会话 `stat` 记忆、活动缓存 FIFO 渐进淘汰、`/usage` 子代理日志按 `(mtime_ns, size)` 缓存、`/tool-text` 大日志子串预筛及一键接力轮询尾部增量读取。
- **前端流式渲染与列表交互提速**：详情流式刷新增加单飞合并与切换 `AbortController` 请求取消，避免慢网请求并发堆积与旧响应乱序回跳；执行过程组按步骤指纹缓存已渲染子块；消息滚动改为 `requestAnimationFrame` 节流并消除强制同步回流；移除列表状态/项目本地筛选后的冗余远端重拉，并为会话卡片开启 `content-visibility: auto`。
- **Android 后台低功耗保活、单进程 Hook 合并与急停子代理联动修复**：
  - Android 后台通知 SSE 升级为 45 秒低频心跳（服务端保留默认 15 秒向后兼容旧版 APK），增加断网免盲重连检查、后台免刷 WebView，并将纯浏览零活跃会话切后台的空转自停时间收敛至 2 分钟。
  - `PreInvocation` 钩子将急停检查与手机远程防 `ask_question` 死锁提示合并至单 Python 进程执行，并移除顶层 `pathlib` / `re` 导入开销。
  - 修复急停路径查询 `conversation_summaries` 主键列名的笔误（`id` → `conversation_id`），恢复本地 SQLite 快速状态判定与运行中子代理联动急停。

### English highlights

- **Client-Side Large Image Compression**: Automatically downscales, EXIF-orients, and JPEG-compresses large raster photos and long screenshots before upload on both the web dashboard and Android system share sheet (small images, animated images, and non-shrinking outputs fall back to original files). Android uses single-canvas affine composition to reduce peak Bitmap memory, while the web client reuses local preview object URLs and immediately releases temporary canvas buffers.
- **HTTP `gzip`, Static `ETag`/`304`, and Parallel First-Load**: Added stdlib `gzip` compression for JSON payloads and pre-compressed static assets with `ETag` / `304 Not Modified` support, paired with `<link rel="modulepreload">` and parallel initial route prefetching to cut cross-network bytes and serial round trips.
- **Incremental Transcript Caching & Hot-Path Server Optimizations**:
  - Added checkpoint-offset incremental parsing for `transcript.jsonl` and lazy line deserialization for `transcript_full.jsonl`.
  - Removed blocking per-refresh `GetConversation` RPC calls on the detail hot path in favor of live SQLite state + async cached annotations, and eliminated redundant `read_state.json` disk writes while watching running sessions.
  - Added project metadata caching, cold-session `stat` memoization, progressive FIFO cache eviction, `(mtime_ns, size)` caching for `/usage` subagent trees, substring pre-filtering for `/tool-text`, and tail-offset reads during context handoff polling.
- **Smoother Streaming UI & List Interactions**: Added singleflight coalescing and `AbortController` cancellation for detail/list fetches, per-step HTML caching inside active progress groups, `requestAnimationFrame`-throttled scroll handling without forced synchronous layouts, local-only tab/project filtering without redundant refetches, and `content-visibility: auto` on conversation cards.
- **Lower-Power Android Watch Service, Combined `PreInvocation` Hook & Subagent Stop Fix**:
  - Negotiated a 45s notification SSE heartbeat on Android (backwards-compatible with older APKs), paused blind reconnect loops while offline, skipped background WebView reloads, and shortened zero-activity background grace period to 2 minutes.
  - Merged `PreInvocation` emergency-stop and mobile `ask_question` deadlock guard into a single lightweight Python process without `pathlib`/`re` import overhead.
  - Fixed `conversation_summaries` primary-key column queries (`conversation_id`) on the emergency-stop path so running subagents are properly discovered and stopped together.

### 升级说明 / Upgrade notes

更新电脑端代码后，重新运行 `bash scripts/install.sh`（Windows 使用 `scripts\install.ps1`），然后重启 Antigravity。已有 Android 客户端可继续连接升级后的服务端；覆盖安装新版 APK（`v1.4.0` / `versionCode=5`）可同时启用后台低功耗长心跳与分享大图单画布低内存压缩。

Update the desktop checkout, rerun the installer, and restart Antigravity. Existing Android clients remain fully compatible with the updated sidecar; install the `v1.4.0` (`versionCode=5`) APK to also enable the 45s low-power background heartbeat and single-canvas share compression.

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
