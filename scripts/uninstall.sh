#!/usr/bin/env bash
set -euo pipefail

SIDECAR_ID="${1:-agy-remote}"
CONFIG_DIR="$HOME/.gemini/config"
SIDECAR_DIR="$CONFIG_DIR/sidecars/$SIDECAR_ID"
HOOK_DEST="$CONFIG_DIR/hooks/agy_remote_stop_guard.py"
ASK_HOOK_DEST="$CONFIG_DIR/hooks/agy_remote_ask_guard.py"

if [ -d "$SIDECAR_DIR" ]; then
  rm -rf "$SIDECAR_DIR"
  echo "Removed sidecar directory: $SIDECAR_DIR"
fi

if [ -f "$HOOK_DEST" ]; then
  rm -f "$HOOK_DEST"
  echo "Removed hook script: $HOOK_DEST"
fi

if [ -f "$ASK_HOOK_DEST" ]; then
  rm -f "$ASK_HOOK_DEST"
  echo "Removed hook script: $ASK_HOOK_DEST"
fi

python3 - "$CONFIG_DIR/config.json" "$CONFIG_DIR/hooks.json" "$SIDECAR_ID" <<'PY'
import json, sys
from pathlib import Path

cfg_path, hooks_path, sid = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]

if cfg_path.is_file():
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    if isinstance(cfg.get("sidecars"), dict) and sid in cfg["sidecars"]:
        del cfg["sidecars"][sid]
        cfg_path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Removed '{sid}' from {cfg_path}")

if hooks_path.is_file():
    hooks = json.loads(hooks_path.read_text(encoding="utf-8"))
    changed = False
    if isinstance(hooks, dict):
        for key in ("agy-remote-stop", "agy-remote-ask-guard"):
            if key in hooks:
                del hooks[key]
                changed = True
                print(f"Removed '{key}' from {hooks_path}")
    if changed:
        hooks_path.write_text(json.dumps(hooks, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
PY

echo "Uninstall complete. Restart Antigravity desktop to stop any running sidecar process."
