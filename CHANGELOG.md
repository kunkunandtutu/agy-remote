# Changelog

All notable changes to **AGY Remote** are documented in this file.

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
