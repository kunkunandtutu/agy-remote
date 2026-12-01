#!/usr/bin/env bash
set -euo pipefail

SIDECAR_ID="${1:-agy-remote}"
CONFIG_DIR="$HOME/.gemini/config"
SIDECAR_DIR="$CONFIG_DIR/sidecars/$SIDECAR_ID"
HOOK_DEST="$CONFIG_DIR/hooks/agy_remote_stop_guard.py"

if [ -d "$SIDECAR_DIR" ]; then
  rm -rf "$SIDECAR_DIR"
  echo "Removed sidecar directory: $SIDECAR_DIR"
fi

if [ -f "$HOOK_DEST" ]; then
  rm -f "$HOOK_DEST"
  echo "Removed hook script: $HOOK_DEST"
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
    if isinstance(hooks, dict) and "agy-remote-stop" in hooks:
        del hooks["agy-remote-stop"]
        hooks_path.write_text(json.dumps(hooks, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Removed 'agy-remote-stop' from {hooks_path}")
PY

echo "Uninstall complete. Restart Antigravity desktop to stop any running sidecar process."
