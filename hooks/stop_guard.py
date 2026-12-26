#!/usr/bin/env python3
"""Antigravity lifecycle hook: emergency stop + mobile ask_question guard for AGY Remote.

Handles:
  - PreInvocation: checks stop_flags first (highest priority terminate), then runs
    the mobile_sessions single-shot SYSTEM_NOTICE injection (idempotent with ask_guard).
  - PostInvocation / Stop: emergency stop handling only.
  - PreToolUse (ask_question): optional standalone denial compatibility.

Uses only json, os, sys, time (no pathlib/re) for minimal per-step startup overhead.
"""

from __future__ import annotations

import json
import os
import sys
import time

_HEX_CHARS = frozenset("0123456789abcdefABCDEF")
_DASH_POS = (8, 13, 18, 23)


def _is_uuid(s: str) -> bool:
    if len(s) != 36:
        return False
    for idx in _DASH_POS:
        if s[idx] != "-":
            return False
    return all(ch in _HEX_CHARS for i, ch in enumerate(s) if i not in _DASH_POS)


def _resolve_sidecar_id() -> str:
    for i, arg in enumerate(sys.argv[1:], 1):
        if arg == "--sidecar-id" and i + 1 < len(sys.argv):
            val = sys.argv[i + 1].strip()
            if val:
                return val
        elif arg.startswith("--sidecar-id="):
            val = arg.split("=", 1)[1].strip()
            if val:
                return val
    return os.environ.get("BOARD_SIDECAR_ID", "agy-remote").strip() or "agy-remote"


APP_DATA_DIR = os.environ.get("ANTIGRAVITY_APP_DATA_DIR") or os.path.join(
    os.path.expanduser("~"), ".gemini", "antigravity"
)
SIDECAR_ID = _resolve_sidecar_id()
DATA_DIR = os.path.join(APP_DATA_DIR, "sidecar_data", SIDECAR_ID, "data")
STOP_FLAGS_DIR = os.path.join(DATA_DIR, "stop_flags")
MOBILE_SESSIONS_DIR = os.path.join(DATA_DIR, "mobile_sessions")
DEFAULT_MESSAGE = "已由手机远程急停（AGY Remote）"
DEFAULT_TTL_SEC = 7200.0
INJECT_MARKER = "[MOBILE-REMOTE-NO-ASK-QUESTION]"
DENY_MARKER = "[MOBILE-REMOTE-ASK-DENIED]"

SYSTEM_NOTICE = (
    f"{INJECT_MARKER} 当前用户正在通过手机远程看板操作，看不到也无法点击桌面端原生 "
    "ask_question 弹窗，调用 ask_question 会阻塞消息队列导致会话卡死。"
    "需要向用户确认或提供选项时，严禁调用 ask_question 工具，请直接在普通回复正文中"
    "用清晰编号列出选项（可标注推荐项）并结束本轮，等待用户发消息回复。"
)

DENY_REASON = (
    f"{DENY_MARKER} 当前用户正在手机远程看板操作，无法点击桌面端 ask_question 选框且会阻塞消息队列。"
    "请不要再调用 ask_question，立即改为在普通回复正文中用清晰编号列出问题和选项（可标注推荐项），"
    "然后直接结束本轮，等待用户发消息回复。"
)


def _emit(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()


def _unlink_quiet(path: str) -> None:
    try:
        os.unlink(path)
    except OSError:
        pass


def _write_marker_atomic(path: str, data: dict) -> None:
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False)
        os.replace(tmp, path)
    except OSError:
        pass


def _load_active_mobile_session(cid: str, last_user_input: str) -> tuple[bool, dict, str]:
    marker_path = os.path.join(MOBILE_SESSIONS_DIR, f"{cid}.json")
    now = time.time()
    data: dict = {}
    active = False

    if os.path.isfile(marker_path):
        try:
            with open(marker_path, "r", encoding="utf-8") as fh:
                parsed = json.load(fh)
            if isinstance(parsed, dict):
                data = parsed
        except Exception:
            data = {}
        expires_at = float(data.get("expires_at") or 0.0)
        if expires_at <= 0.0 or now <= expires_at:
            active = True
        else:
            _unlink_quiet(marker_path)
            data = {}

    if not active and ("[手机远程]" in last_user_input or "[手机远程-一键接力]" in last_user_input):
        active = True
        data = {
            "conversation_id": cid,
            "source": "last_user_input",
            "updated_at": now,
            "expires_at": now + DEFAULT_TTL_SEC,
            "prompt_injected": False,
        }
        _write_marker_atomic(marker_path, data)

    return active, data, marker_path


def _check_stop_flag(cid: str, event: str) -> bool:
    flag_path = os.path.join(STOP_FLAGS_DIR, f"{cid}.json")
    if not os.path.isfile(flag_path):
        return False

    if event == "Stop":
        _unlink_quiet(flag_path)
        _emit({})
        return True

    if event not in ("PreInvocation", "PostInvocation"):
        return False

    try:
        with open(flag_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except Exception:
        data = {}

    now = time.time()
    expires_at = float(data.get("expires_at") or 0.0)
    _unlink_quiet(flag_path)

    if expires_at and now > expires_at:
        return False

    user_msg = str(data.get("message") or "").strip() or DEFAULT_MESSAGE
    _emit(
        {
            "injectSteps": [
                {
                    "errorMessage": {
                        "userMessage": user_msg,
                    }
                }
            ],
            "terminationBehavior": "terminate",
        }
    )
    return True


def main() -> int:
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        _emit({})
        return 0

    cid = str(payload.get("conversationId") or "").strip()
    if not _is_uuid(cid):
        _emit({})
        return 0

    event = str(payload.get("hookEventName") or "").strip()
    if _check_stop_flag(cid, event):
        return 0

    if event == "PreInvocation":
        last_user_input = str(payload.get("lastUserInput") or "")
        active, data, marker_path = _load_active_mobile_session(cid, last_user_input)
        if active and not data.get("prompt_injected"):
            data["prompt_injected"] = True
            data["prompt_injected_at"] = time.time()
            _write_marker_atomic(marker_path, data)
            _emit(
                {
                    "injectSteps": [
                        {
                            "systemMessage": {
                                "systemMessage": SYSTEM_NOTICE,
                            }
                        }
                    ]
                }
            )
            return 0
    elif event == "PreToolUse":
        tool_call = payload.get("toolCall")
        tool_name = str(tool_call.get("name") if isinstance(tool_call, dict) else "").strip()
        if tool_name == "ask_question":
            last_user_input = str(payload.get("lastUserInput") or "")
            active, _, _ = _load_active_mobile_session(cid, last_user_input)
            if active:
                _emit({"decision": "deny", "reason": DENY_REASON})
                return 0

    _emit({})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
