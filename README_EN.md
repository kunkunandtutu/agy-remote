# AGY Remote

English | [简体中文](./README.md)

A lightweight Android app & zero-dependency web dashboard for monitoring and interacting with your desktop Antigravity sessions over your own private overlay network (EasyTier, Tailscale, ZeroTier, WireGuard, or LAN).

> **Disclaimer**: This is an unofficial community project built exclusively on Antigravity's official Sidecar APIs (`agentapi`, `product.v1.ConversationService`), read-only local data, and official Lifecycle Hooks.

## Screenshots

| Session List (Dark) | Live Chat & Stop (Dark) | Artifacts Preview (Light) | New Session |
| :---: | :---: | :---: | :---: |
| <img src="./docs/screenshots/01-list-dark.png" width="210" alt="Session List" /> | <img src="./docs/screenshots/02-chat-dark.png" width="210" alt="Live Chat" /> | <img src="./docs/screenshots/03-artifacts-light.png" width="210" alt="Artifacts Preview" /> | <img src="./docs/screenshots/04-new-session-dark.png" width="210" alt="New Session" /> |

## Highlights

- **Real-time Session Dashboard**: Fast read-only access to local `conversation_summaries.db`, incrementally cached `transcript.jsonl`, and Artifacts with built-in HTTP `gzip` & `ETag`/`304` validation, synced live via SSE.
- **Task progress and history**. When an agent uses `update_steps`, the checklist shows completed, active, and pending tasks. Progress opens during the current turn and folds when it ends. Expand a tool to load or copy its recorded text. Incomplete records are labeled.
- **Mobile reading**. View tables and progress full screen. Scroll up to minimize the composer, then tap Reply to resume. Tap the subagent count to expand the strip.
- **Remote Messaging & Smart Image Sharing**: Send multi-line messages, upload images/files, or share directly from other Android apps into any desktop conversation (large photos and long screenshots are automatically downscaled and EXIF-oriented client-side before upload).
- **New Conversations, Token Usage Sheet & Context Handoff**: Monitor active context window & cache hit rate, inspect aggregated main/subagent and per-model token usage, and trigger automated desktop-side context handoff to a fresh session.
- **Android Background Alerts**: Native SSE watch service pushes Android notifications when a turn finishes, asks a question, or hits an error.
- **Remote Emergency Stop (Optional Hook)**: Stop running conversations and subagents from your phone via official lifecycle hooks.
- **On-Demand Quota Check (Optional CLI)**: Manually check 5-hour & weekly quota remaining and reset times via official read-only `agy usage --json` (no OAuth credential access, no auto-polling).
- **Random Access Token by Default**: Auto-generated access token prevents unauthorized access on shared networks (can be disabled by clearing `BOARD_ACCESS_TOKEN`).
- **Minimal Footprint**: Pure Python 3.9+ stdlib server, dependency-free frontend, and a ~420 KB native Android APK (no Gradle required).

## Quick Start

### 1. Install the Desktop Sidecar (macOS / Linux / Windows)

**macOS / Linux:**
```bash
git clone https://github.com/kunkunandtutu/agy-remote.git
cd agy-remote
bash scripts/install.sh
```

**Windows (PowerShell):**
```powershell
git clone https://github.com/kunkunandtutu/agy-remote.git
cd agy-remote
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

Restart Antigravity Desktop after installation. The installer prints an `agyremote://connect?...` pairing string.

### 2. Install the Android APK & Connect

1. Download `agy-remote-v*.apk` from **GitHub Releases** and install it on your Android phone (Android 8.0+).
2. Copy the `agyremote://connect?...` pairing string from your computer to your phone clipboard.
3. Open **AGY Remote** → tap **Paste Pairing String** → tap **Test & Connect**.

## Development & Tests

```bash
# Server & hook tests
python3 -m unittest discover -s tests -v

# Frontend syntax check
node --check server/web/app.js
node --test tests/board-process.test.mjs

# Build Android APK (requires ANDROID_HOME + JDK 11+)
bash android/build.sh
```

## License

[MIT](./LICENSE)
