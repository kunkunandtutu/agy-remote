from __future__ import annotations

import http.client
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SERVER_PATH = REPO_ROOT / "server" / "server.py"
HOOK_PATH = REPO_ROOT / "hooks" / "stop_guard.py"
ASK_HOOK_PATH = REPO_ROOT / "hooks" / "ask_guard.py"


def _load_server_module(env_overrides: dict[str, str]):
    old_env = {}
    for k, v in env_overrides.items():
        old_env[k] = os.environ.get(k)
        os.environ[k] = v
    try:
        mod_name = f"agy_remote_server_{time.time_ns()}"
        spec = importlib.util.spec_from_file_location(mod_name, str(SERVER_PATH))
        mod = importlib.util.module_from_spec(spec)
        assert spec and spec.loader
        spec.loader.exec_module(mod)
        return mod
    finally:
        for k, prev in old_env.items():
            if prev is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = prev


class TestBindSafety(unittest.TestCase):
    def test_bind_config_rules(self):
        with tempfile.TemporaryDirectory() as tmp:
            mod = _load_server_module(
                {
                    "ANTIGRAVITY_APP_DATA_DIR": tmp,
                    "BOARD_BIND_HOST": "127.0.0.1",
                    "BOARD_ACCESS_TOKEN": "",
                }
            )
            ok, _ = mod._validate_bind_config("0.0.0.0", False, "secret")
            self.assertFalse(ok)

            ok, _ = mod._validate_bind_config("0.0.0.0", True, "")
            self.assertFalse(ok)

            ok, _ = mod._validate_bind_config("0.0.0.0", True, "strong-token")
            self.assertTrue(ok)

            ok, _ = mod._validate_bind_config("10.0.0.2", False, "")
            self.assertTrue(ok)


class TestServerAuthAndUploads(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.token = "test-secret-token-123456"
        self.mod = _load_server_module(
            {
                "ANTIGRAVITY_APP_DATA_DIR": self.tmpdir.name,
                "BOARD_SIDECAR_ID": "agy-remote-test",
                "BOARD_BIND_HOST": "127.0.0.1",
                "BOARD_PORT": "0",
                "BOARD_ACCESS_TOKEN": self.token,
            }
        )
        self.httpd = self.mod.BoardHTTPServer(("127.0.0.1", 0), self.mod.BoardHandler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmpdir.cleanup()

    def _req(self, method: str, path: str, body: bytes | None = None, headers: dict | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            raw = resp.read()
            return resp.status, dict(resp.getheaders()), raw
        finally:
            conn.close()

    def test_health_and_auth_lifecycle(self):
        # 1. Health is public and reports auth_required=True
        st, _, raw = self._req("GET", "/api/health")
        self.assertEqual(st, 200)
        data = json.loads(raw)
        self.assertTrue(data["ok"])
        self.assertTrue(data["auth_required"])

        # 2. /api/auth/me without credentials -> authenticated=False
        st, _, raw = self._req("GET", "/api/auth/me")
        self.assertEqual(st, 200)
        self.assertFalse(json.loads(raw)["authenticated"])

        # 3. Protected endpoint without token -> 401
        st, _, _ = self._req("GET", "/api/conversations")
        self.assertEqual(st, 401)

        # 4. Login with wrong token -> 401
        st, _, _ = self._req(
            "POST",
            "/api/auth/login",
            body=json.dumps({"token": "wrong"}).encode(),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(st, 401)

        # 5. Login with correct token -> 200 + Set-Cookie
        st, hdrs, raw = self._req(
            "POST",
            "/api/auth/login",
            body=json.dumps({"token": self.token}).encode(),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(st, 200)
        self.assertTrue(json.loads(raw)["authenticated"])
        set_cookie = hdrs.get("Set-Cookie", "")
        self.assertIn("agy_remote_token=", set_cookie)
        self.assertIn("HttpOnly", set_cookie)

        cookie_pair = set_cookie.split(";", 1)[0]

        # 6. Access with Cookie -> 200
        st, _, raw = self._req("GET", "/api/auth/me", headers={"Cookie": cookie_pair})
        self.assertEqual(st, 200)
        self.assertTrue(json.loads(raw)["authenticated"])

        # 7. Access with Bearer header -> 200
        st, _, _ = self._req(
            "GET",
            "/api/notifications/config",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(st, 200)

        # 8. Unknown API route -> 404 even when authenticated
        st, _, _ = self._req(
            "GET",
            "/api/unknown-endpoint",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(st, 404)

    def test_upload_and_path_traversal_protection(self):
        auth_hdr = {"Authorization": f"Bearer {self.token}", "Content-Type": "text/plain"}

        # Upload succeeds with auth
        st, _, raw = self._req(
            "POST",
            "/api/uploads?conversation_id=drafts&filename=hello.txt",
            body=b"hello world",
            headers=auth_hdr,
        )
        self.assertEqual(st, 200)
        att = json.loads(raw)["attachment"]
        self.assertEqual(att["size"], 11)

        # Download succeeds with auth
        st, _, data = self._req("GET", att["url"], headers={"Authorization": f"Bearer {self.token}"})
        self.assertEqual(st, 200)
        self.assertEqual(data, b"hello world")

        # Download blocked without auth
        st, _, _ = self._req("GET", att["url"])
        self.assertEqual(st, 401)

        # Path traversal blocked
        st, _, _ = self._req(
            "GET",
            "/api/uploads/drafts/..%2F..%2Fetc%2Fpasswd",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(st, 404)

        # Delete works
        st, _, _ = self._req("DELETE", att["url"], headers={"Authorization": f"Bearer {self.token}"})
        self.assertEqual(st, 200)


class TestServerNoAuthMode(unittest.TestCase):
    def test_no_auth_allows_direct_access(self):
        with tempfile.TemporaryDirectory() as tmp:
            mod = _load_server_module(
                {
                    "ANTIGRAVITY_APP_DATA_DIR": tmp,
                    "BOARD_BIND_HOST": "127.0.0.1",
                    "BOARD_ACCESS_TOKEN": "",
                }
            )
            httpd = mod.BoardHTTPServer(("127.0.0.1", 0), mod.BoardHandler)
            port = httpd.server_address[1]
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                conn.request("GET", "/api/auth/me")
                resp = conn.getresponse()
                data = json.loads(resp.read())
                conn.close()
                self.assertEqual(resp.status, 200)
                self.assertTrue(data["authenticated"])
                self.assertFalse(data["auth_required"])
            finally:
                httpd.shutdown()
                httpd.server_close()


class TestStopGuardHook(unittest.TestCase):
    def test_hook_passthrough_and_terminate(self):
        cid = "12345678-1234-1234-1234-1234567890ab"
        with tempfile.TemporaryDirectory() as tmp:
            env = os.environ.copy()
            env["ANTIGRAVITY_APP_DATA_DIR"] = tmp
            cmd = [sys.executable, str(HOOK_PATH), "--sidecar-id", "agy-remote-test"]

            # No flag -> empty JSON
            payload = json.dumps({"conversationId": cid, "hookEventName": "PreInvocation"})
            proc = subprocess.run(cmd, input=payload, text=True, capture_output=True, env=env, check=True)
            self.assertEqual(json.loads(proc.stdout), {})

            # Write flag -> terminates and consumes flag
            flag_dir = Path(tmp) / "sidecar_data" / "agy-remote-test" / "data" / "stop_flags"
            flag_dir.mkdir(parents=True, exist_ok=True)
            flag_file = flag_dir / f"{cid}.json"
            flag_file.write_text(
                json.dumps({"message": "手动急停测试", "expires_at": time.time() + 60}),
                encoding="utf-8",
            )
            proc = subprocess.run(cmd, input=payload, text=True, capture_output=True, env=env, check=True)
            out = json.loads(proc.stdout)
            self.assertEqual(out.get("terminationBehavior"), "terminate")
            self.assertFalse(flag_file.exists())


class TestAskGuardHook(unittest.TestCase):
    def test_desktop_passthrough_and_mobile_guard(self):
        cid = "abcdef12-3456-7890-abcd-ef1234567890"
        with tempfile.TemporaryDirectory() as tmp:
            env = os.environ.copy()
            env["ANTIGRAVITY_APP_DATA_DIR"] = tmp
            cmd = [sys.executable, str(ASK_HOOK_PATH), "--sidecar-id", "agy-remote-test"]

            # 1. Non-mobile desktop session -> passthrough on both PreInvocation and PreToolUse
            pre_tool_payload = json.dumps(
                {
                    "conversationId": cid,
                    "hookEventName": "PreToolUse",
                    "toolCall": {"id": "tc1", "name": "ask_question", "args": {"questions": []}},
                }
            )
            proc = subprocess.run(cmd, input=pre_tool_payload, text=True, capture_output=True, env=env, check=True)
            self.assertEqual(json.loads(proc.stdout), {})

            pre_inv_payload = json.dumps({"conversationId": cid, "hookEventName": "PreInvocation"})
            proc = subprocess.run(cmd, input=pre_inv_payload, text=True, capture_output=True, env=env, check=True)
            self.assertEqual(json.loads(proc.stdout), {})

            # 2. Mark mobile session via server helper -> PreInvocation injects once, then deduplicates
            mod = _load_server_module(
                {
                    "ANTIGRAVITY_APP_DATA_DIR": tmp,
                    "BOARD_SIDECAR_ID": "agy-remote-test",
                    "BOARD_BIND_HOST": "127.0.0.1",
                }
            )
            mod._touch_mobile_session(cid, source="create")

            proc = subprocess.run(cmd, input=pre_inv_payload, text=True, capture_output=True, env=env, check=True)
            out1 = json.loads(proc.stdout)
            self.assertEqual(len(out1.get("injectSteps") or []), 1)
            self.assertIn("[MOBILE-REMOTE-NO-ASK-QUESTION]", out1["injectSteps"][0]["systemMessage"]["systemMessage"])

            # Second PreInvocation must not re-inject
            proc = subprocess.run(cmd, input=pre_inv_payload, text=True, capture_output=True, env=env, check=True)
            self.assertEqual(json.loads(proc.stdout), {})

            # Touching mobile session again preserves prompt_injected flag
            mod._touch_mobile_session(cid, source="message")
            proc = subprocess.run(cmd, input=pre_inv_payload, text=True, capture_output=True, env=env, check=True)
            self.assertEqual(json.loads(proc.stdout), {})

            # 3. PreToolUse for ask_question -> hard deny; other tools -> passthrough
            proc = subprocess.run(cmd, input=pre_tool_payload, text=True, capture_output=True, env=env, check=True)
            deny_out = json.loads(proc.stdout)
            self.assertEqual(deny_out.get("decision"), "deny")
            self.assertIn("[MOBILE-REMOTE-ASK-DENIED]", deny_out.get("reason") or "")

            other_tool_payload = json.dumps(
                {
                    "conversationId": cid,
                    "hookEventName": "PreToolUse",
                    "toolCall": {"id": "tc2", "name": "run_command", "args": {"CommandLine": "ls"}},
                }
            )
            proc = subprocess.run(cmd, input=other_tool_payload, text=True, capture_output=True, env=env, check=True)
            self.assertEqual(json.loads(proc.stdout), {})

            # 4. Expired mobile session -> passthrough and cleaned up
            marker = Path(tmp) / "sidecar_data" / "agy-remote-test" / "data" / "mobile_sessions" / f"{cid}.json"
            marker.write_text(json.dumps({"expires_at": time.time() - 10}), encoding="utf-8")
            proc = subprocess.run(cmd, input=pre_tool_payload, text=True, capture_output=True, env=env, check=True)
            self.assertEqual(json.loads(proc.stdout), {})
            self.assertFalse(marker.exists())

            # 5. Fallback detection via [手机远程] prefix in lastUserInput
            tagged_pre_tool = json.dumps(
                {
                    "conversationId": cid,
                    "hookEventName": "PreToolUse",
                    "lastUserInput": "[手机远程] 帮我看下这个报错",
                    "toolCall": {"id": "tc3", "name": "ask_question", "args": {}},
                }
            )
            proc = subprocess.run(cmd, input=tagged_pre_tool, text=True, capture_output=True, env=env, check=True)
            self.assertEqual(json.loads(proc.stdout).get("decision"), "deny")


class TestManualQuota(unittest.TestCase):
    SAMPLE_AGY_OUTPUT = json.dumps(
        {
            "conversation_id": "",
            "status": "SUCCESS",
            "duration_seconds": 0,
            "num_turns": 0,
            "usage": {"total_tokens": 0},
            "command": {
                "name": "usage",
                "data": {
                    "description": "Shared quota description",
                    "groups": [
                        {
                            "name": "Gemini Models",
                            "description": "Gemini 4 Neon, Carbon",
                            "buckets": [
                                {
                                    "id": "gemini-weekly",
                                    "name": "Weekly Limit Remaining",
                                    "window": "weekly",
                                    "remaining_fraction": 0.9023,
                                    "reset_time": "2026-12-12T21:51:29Z",
                                },
                                {
                                    "id": "gemini-5h",
                                    "name": "Five Hour Limit Remaining",
                                    "window": "5h",
                                    "remaining_fraction": 0.976,
                                    "reset_time": "2026-12-07T08:39:52Z",
                                },
                            ],
                        },
                        {
                            "name": "Claude and GPT models",
                            "description": "Claude Opus 5.5",
                            "buckets": [
                                {
                                    "id": "3p-5h",
                                    "name": "Five Hour Limit Remaining",
                                    "window": "5h",
                                    "remaining_fraction": 1.0,
                                    "reset_time": "1970-01-01T00:00:00Z",
                                }
                            ],
                        },
                    ],
                },
            },
        }
    )

    def test_manual_quota_endpoints_and_cooldown(self):
        with tempfile.TemporaryDirectory() as tmp:
            count_file = Path(tmp) / "calls.txt"
            mock_agy = Path(tmp) / "mock-agy"
            mock_agy.write_text(
                f"""#!{sys.executable}
import sys
from pathlib import Path
assert sys.argv[1:] == ["usage", "--json"], sys.argv
p = Path({str(count_file)!r})
prev = int(p.read_text()) if p.exists() else 0
p.write_text(str(prev + 1))
print({self.SAMPLE_AGY_OUTPUT!r})
""",
                encoding="utf-8",
            )
            mock_agy.chmod(0o755)

            token = "quota-secret-token"
            mod = _load_server_module(
                {
                    "ANTIGRAVITY_APP_DATA_DIR": tmp,
                    "BOARD_SIDECAR_ID": "agy-remote-quota-test",
                    "BOARD_BIND_HOST": "127.0.0.1",
                    "BOARD_PORT": "0",
                    "BOARD_ACCESS_TOKEN": token,
                    "BOARD_AGY_BIN": str(mock_agy),
                }
            )
            httpd = mod.BoardHTTPServer(("127.0.0.1", 0), mod.BoardHandler)
            port = httpd.server_address[1]
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            auth_hdr = {"Authorization": f"Bearer {token}"}
            try:
                def req(method: str, path: str, headers: dict | None = None):
                    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    try:
                        conn.request(method, path, body=b"{}" if method == "POST" else None, headers=headers or {})
                        resp = conn.getresponse()
                        return resp.status, json.loads(resp.read().decode("utf-8"))
                    finally:
                        conn.close()

                # 1. Protected by auth
                st, _ = req("GET", "/api/quota")
                self.assertEqual(st, 401)
                st, _ = req("POST", "/api/quota/refresh")
                self.assertEqual(st, 401)

                # 2. GET /api/quota reads cache only, must NOT invoke CLI
                st, snap = req("GET", "/api/quota", headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertTrue(snap["available"])
                self.assertIsNone(snap["data"])
                self.assertFalse(count_file.exists())

                # 3. POST /api/quota/refresh runs mock CLI once and sorts 5h before weekly
                st, refreshed = req("POST", "/api/quota/refresh", headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertFalse(refreshed["from_cache"])
                self.assertEqual(count_file.read_text(), "1")
                groups = refreshed["data"]["groups"]
                self.assertEqual(len(groups), 2)
                self.assertEqual(groups[0]["buckets"][0]["window"], "5h")
                self.assertEqual(groups[0]["buckets"][0]["remaining_percent"], 97.6)
                self.assertTrue(groups[0]["buckets"][0]["reset_active"])
                # Epoch 0 reset_time normalized to inactive
                self.assertFalse(groups[1]["buckets"][0]["reset_active"])
                self.assertEqual(groups[1]["buckets"][0]["reset_time"], "")

                # 4. Immediate second refresh hits cooldown cache without re-running CLI
                st, cached = req("POST", "/api/quota/refresh", headers=auth_hdr)
                self.assertEqual(st, 200)
                self.assertTrue(cached["from_cache"])
                self.assertEqual(count_file.read_text(), "1")
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_missing_agy_returns_503(self):
        with tempfile.TemporaryDirectory() as tmp:
            mod = _load_server_module(
                {
                    "ANTIGRAVITY_APP_DATA_DIR": tmp,
                    "BOARD_BIND_HOST": "127.0.0.1",
                    "BOARD_ACCESS_TOKEN": "",
                    "BOARD_AGY_BIN": str(Path(tmp) / "nonexistent-agy"),
                }
            )
            status, snap = mod.refresh_quota_manual()
            self.assertEqual(status, 503)
            self.assertFalse(snap["available"])
            self.assertIn("agy", snap["error"])


if __name__ == "__main__":
    unittest.main()
