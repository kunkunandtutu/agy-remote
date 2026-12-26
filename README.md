# AGY Remote

[English](./README_EN.md) | 简体中文

基于 Antigravity 官方 Sidecar 与 Lifecycle Hooks 机制的手机端远程控制看板（Android 原生壳 App + 零依赖 PWA），让你通过自己的个人内网组网（EasyTier / Tailscale / ZeroTier / WireGuard / 局域网）在手机上随时监控并交互桌面端 Antigravity 会话。

> **免责声明**：本项目为社区开源工具，非 Antigravity 官方出品。所有功能均通过官方 Sidecar 接口（`agentapi`、`product.v1.ConversationService`）、只读本地数据与官方 Lifecycle Hooks 实现，不读取 OAuth 凭据，不涉及任何协议绕过。

## 界面预览

| 会话列表（深色） | 实时对话与急停（深色） | Artifacts 产物预览（浅色） | 跨项目新建会话 |
| :---: | :---: | :---: | :---: |
| <img src="./docs/screenshots/01-list-dark.png" width="210" alt="会话列表" /> | <img src="./docs/screenshots/02-chat-dark.png" width="210" alt="实时对话与上下文监控" /> | <img src="./docs/screenshots/03-artifacts-light.png" width="210" alt="浅色模式 Artifacts 产物预览" /> | <img src="./docs/screenshots/04-new-session-dark.png" width="210" alt="跨项目新建会话" /> |

## 核心能力

- **实时看板与多会话追踪**：只读访问本地 `conversation_summaries.db`、`transcript.jsonl`（冻结边界增量解析与分页秒开）及 Artifacts 产物；内置 HTTP `gzip` 与 `ETag`/`304` 压缩缓存，SSE 增量推送运行态（含主推理、后台任务、子代理进度）与未读标记。
- **任务进度与过程回看**。会话使用 `update_steps` 时，清单会显示已完成、进行中和待办图标。当前轮运行时展开进展，结束后点「过程」回看。工具记录支持按需查看和复制原文，源记录不完整时会注明。
- **手机阅读**。点「全屏」阅读过程或表格，上翻时收起输入框，点「回复消息」继续输入。子代理栏默认收起，点顶部的子代理数量展开。
- **锁屏可用远程发消息 & 附件智能压缩上传**：支持多行输入、选图/选文件上传、以及直接从手机系统「分享」图片/文档/文本到指定会话或新建会话（大尺寸照片与长截图在客户端自动压缩并校正 EXIF 方向后再上传）。
- **跨项目新建会话、Token 用量面板 & 上下文一键接力**：实时查看当前上下文窗口与缓存命中率，聚合统计主会话、子代理与分模型累计 Token 消耗，并支持桌面端后台自动总结交接、开启 0% 上下文新会话。
- **后台推送提醒（Android）**：会话推理完成、`ask_question` 等待确认或发生错误时，Android 后台服务推送系统通知，点击直达对应会话。
- **手机远程急停（可选 Hook）**：通过官方 `PreInvocation` / `PostInvocation` Hook 实现一键急停正在运行的会话及子代理。
- **手动查询账号额度（可选 CLI）**：通过官方只读子命令 `agy usage --json` 手动按需查看 5 小时 / 每周限额剩余与重置时间，不读取 OAuth 凭据，无自动轮询。
- **默认随机访问口令（可关闭）**：安装脚本默认生成高强度随机 Access Token，防止局域网/共享组网下被他人误连或越权操作；个人独享私网时可随时清空关闭。
- **极简零依赖**：服务端仅依赖 Python 3.9+ 标准库；Android APK 无第三方依赖，体积极小（~420 KB）。

## 前置条件

1. 电脑端（**macOS** 或 **Windows**）已安装并登录 Antigravity 桌面端，且已安装 **Python 3.9+**。
2. 手机（**Android 8.0+**）与电脑之间已打通任意个人内部组网（例如 EasyTier、Tailscale、ZeroTier、WireGuard，或同一家庭/办公局域网）。

---

## 快速开始（约 1 分钟）

### 第一步：在电脑端安装 Sidecar

克隆或下载本仓库后，根据你的桌面操作系统运行一键安装脚本：

**macOS / Linux：**
```bash
git clone https://github.com/kunkunandtutu/agy-remote.git
cd agy-remote
bash scripts/install.sh
```

**Windows (PowerShell)：**
```powershell
git clone https://github.com/kunkunandtutu/agy-remote.git
cd agy-remote
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

安装脚本会自动完成以下操作：
1. 自动检测 Python 3.9+ 路径；
2. 列出本机内网/虚拟组网 IP 供选择（也支持 `0.0.0.0` 全网卡监听，需开启口令保护）；
3. 默认生成随机访问口令 `BOARD_ACCESS_TOKEN`（可交互选择关闭）；
4. 安装服务端到 `~/.gemini/config/sidecars/agy-remote/`，并安全备份后合并写入 `config.json` 及可选的急停 Hook（`hooks.json`）；
5. 终端打印 **Android 一键配对串**（形如 `agyremote://connect?url=...&token=...`）和浏览器访问地址。

> **重要**：安装完成后请 **重启 Antigravity 桌面端** 以拉起 Sidecar 服务。Windows 用户如遇连接超时，请按脚本末尾提示放行防火墙对应 TCP 端口（默认 `4090`）。

### 第二步：安装 Android App 并配对

1. 前往本仓库的 **Releases** 页面下载最新 `agy-remote-v*.apk` 并安装到 Android 手机（也可自行执行 `bash android/build.sh` 编译）。
2. 将电脑端安装脚本输出的 `agyremote://connect?...` 配对串复制到手机剪贴板。
3. 打开手机上的 **AGY Remote** App → 点击 **「粘贴配对串」** → 点击 **「测试并连接」** 即可完成连接！
4. 后续如需修改地址、口令或切换多台电脑，可随时点击首页右上角 **⚙** 图标调整。

> 不安装 APK 也可以直接用手机浏览器打开安装脚本打印的 `浏览器直达` 链接使用 PWA 版本。

---

## 安全与配置说明

配置文件位于 `~/.gemini/config/sidecars/agy-remote/sidecar.json`（修改后需重启 Antigravity 生效）：

| 环境变量 | 说明 | 默认值 |
|---|---|---|
| `BOARD_BIND_HOST` | 服务端监听 IP（强烈建议绑定个人组网网卡 IP） | 安装时选择 |
| `BOARD_PORT` | 服务端监听端口 | `4090` |
| `BOARD_ACCESS_TOKEN` | 访问口令。**留空字符串 `""` 即可关闭鉴权** | 安装时随机生成 |
| `BOARD_ALLOW_ALL_INTERFACES` | 设为 `1` 时允许绑定 `0.0.0.0`（硬性要求 `BOARD_ACCESS_TOKEN` 非空） | `0` |
| `BOARD_IGNORE_SYSTEM_PATTERNS` | 逗号分隔的额外系统消息忽略关键词（可选） | `""` |
| `BOARD_AGY_BIN` | 官方 `agy` CLI 可执行文件路径，用于手动额度查询（可选） | 自动探测 |

- **鉴权机制**：支持 `Authorization: Bearer <token>`（Android 原生上传与后台 SSE 通知）以及 `HttpOnly; SameSite=Lax` Cookie（WebView 与浏览器会话）。
- **禁止无保护监听公网**：严禁在无口令情况下暴露到公网或不可信局域网。

---

## 本地开发与构建

### 运行测试
```bash
python3 -m unittest discover -s tests -v
node --check server/web/app.js
node --test tests/board-process.test.mjs
```

### 构建 Android APK（无需 Gradle）
确保本机已配置 `ANDROID_HOME`（含任意版本 `build-tools` 与 `platforms`）及 JDK 11+：
```bash
# 本地临时调试签名构建
bash android/build.sh

# 指定正式发布签名（或通过 GitHub Actions Secrets 自动签名发版）
AGY_KEYSTORE_PATH=/path/to/release.keystore \
AGY_KEYSTORE_PASS=xxx \
AGY_KEY_ALIAS=agyremote \
AGY_KEY_PASS=xxx \
bash android/build.sh
```

### 卸载
```bash
bash scripts/uninstall.sh
```

## 常见问题

- **连不上电脑端服务**：确认手机和电脑组网工具均在线、电脑端已重启 Antigravity、且 Windows 防火墙或 macOS 防火墙未拦截 `4090` 端口。日志位于 `~/.gemini/antigravity/sidecar_data/agy-remote/logs/`。
- **手机端看不到「急停」按钮**：说明未安装或未启用 `hooks.json` 中的 `agy-remote-stop` Hook；重新运行安装脚本并选择安装急停 Hook 后重启 Antigravity 即可。
- **切网（Wi-Fi ↔ 5G）后短暂断流**：App 内置网络切换自动重连监听，通常 2–6 秒内自动恢复。

## License

[MIT](./LICENSE)
