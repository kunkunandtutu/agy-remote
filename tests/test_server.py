from __future__ import annotations

import http.client
import importlib.util
import json
import os
import sqlite3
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


class TestConversationUsage(unittest.TestCase):
    MAIN_CID = "11111111-1111-1111-1111-111111111111"
    SUB1_CID = "22222222-2222-2222-2222-222222222222"
    SUB2_CID = "33333333-3333-3333-3333-333333333333"
    SUB3_CID = "44444444-4444-4444-4444-444444444444"
    FALLBACK_CID = "55555555-5555-5555-5555-555555555555"
    MISSING_CID = "66666666-6666-6666-6666-666666666666"

    def _write_transcript(self, app_dir: Path, cid: str, lines: list[str]) -> None:
        tpath = app_dir / "brain" / cid / ".system_generated" / "logs" / "transcript.jsonl"
        tpath.parent.mkdir(parents=True, exist_ok=True)
        tpath.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")

    def _create_db(self, app_dir: Path, rows: list[tuple]) -> None:
        db_path = app_dir / "conversation_summaries.db"
        con = sqlite3.connect(str(db_path))
        try:
            con.execute(
                """
                CREATE TABLE conversation_summaries (
                    conversation_id TEXT PRIMARY KEY,
                    title TEXT,
                    agent_name TEXT,
                    status TEXT,
                    killed INTEGER,
                    parent_conversation_id TEXT,
                    nesting_depth INTEGER,
                    last_modified_time TEXT,
                    not_fully_idle INTEGER
                )
                """
            )
            con.executemany(
                """
                INSERT INTO conversation_summaries (
                    conversation_id, title, agent_name, status, killed,
                    parent_conversation_id, nesting_depth, last_modified_time, not_fully_idle
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
            con.commit()
        finally:
            con.close()

    def test_scan_transcript_usage_single_multi_empty_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            app_dir = Path(tmp)
            mod = _load_server_module(
                {
                    "ANTIGRAVITY_APP_DATA_DIR": tmp,
                    "BOARD_BIND_HOST": "127.0.0.1",
                }
            )
            # Missing transcript
            missing = mod._scan_transcript_usage(self.MISSING_CID)
            self.assertEqual(missing["turns"], 0)
            self.assertEqual(missing["models"], [])
            self.assertEqual(missing["last_context_tokens"], 0)

            # Empty transcript
            self._write_transcript(app_dir, self.FALLBACK_CID, [])
            empty = mod._scan_transcript_usage(self.FALLBACK_CID)
            self.assertEqual(empty["turns"], 0)
            self.assertEqual(empty["by_model"], {})

            # Single model
            self._write_transcript(
                app_dir,
                self.SUB1_CID,
                [
                    json.dumps({"type": "USER_INPUT", "content": "hi"}),
                    json.dumps(
                        {
                            "type": "PLANNER_RESPONSE",
                            "model": "gemini-4-hydrogen",
                            "input_tokens": 100,
                            "cache_read_tokens": 900,
                            "output_tokens": 50,
                        }
                    ),
                    json.dumps(
                        {
                            "type": "PLANNER_RESPONSE",
                            "model": "gemini-4-hydrogen",
                            "input_tokens": 0,
                            "cache_read_tokens": 0,
                            "output_tokens": 0,
                        }
                    ),
                ],
            )
            single = mod._scan_transcript_usage(self.SUB1_CID)
            self.assertEqual(single["turns"], 1)
            self.assertEqual(single["models"], ["gemini-4-hydrogen"])
            self.assertEqual(single["last_context_tokens"], 1000)

            # Multi-model switching + invalid json + missing model -> unknown
            self._write_transcript(
                app_dir,
                self.MAIN_CID,
                [
                    "{bad json with PLANNER_RESPONSE",
                    json.dumps(
                        {
                            "type": "PLANNER_RESPONSE",
                            "model": "gemini-4-neon",
                            "input_tokens": 200,
                            "cache_read_tokens": 800,
                            "output_tokens": 100,
                        }
                    ),
                    json.dumps(
                        {
                            "type": "PLANNER_RESPONSE",
                            "model": "",
                            "input_tokens": 50,
                            "cache_read_tokens": 150,
                            "output_tokens": 20,
                        }
                    ),
                    json.dumps(
                        {
                            "type": "PLANNER_RESPONSE",
                            "model": "gemini-4-neon",
                            "input_tokens": 300,
                            "cache_read_tokens": 1700,
                            "output_tokens": 80,
                        }
                    ),
                ],
            )
            multi = mod._scan_transcript_usage(self.MAIN_CID)
            self.assertEqual(multi["turns"], 3)
            self.assertEqual(multi["models"], ["gemini-4-neon", "unknown"])
            self.assertEqual(multi["input_tokens"], 550)
            self.assertEqual(multi["cache_read_tokens"], 2650)
            self.assertEqual(multi["output_tokens"], 200)
            self.assertEqual(multi["last_context_tokens"], 2000)
            self.assertEqual(multi["by_model"]["gemini-4-neon"]["turns"], 2)
            self.assertEqual(multi["by_model"]["unknown"]["turns"], 1)

    def test_get_conversation_usage_summary_tree_cycle_fallback_and_routes(self):
        with tempfile.TemporaryDirectory() as tmp:
            app_dir = Path(tmp)
            # Cycle in DB: MAIN -> SUB1 (running) -> SUB3 (killed, depth 2) -> MAIN (cycle back)
            # and MAIN -> SUB2 (idle, higher tokens than SUB3, same model as SUB1)
            self._create_db(
                app_dir,
                [
                    (self.MAIN_CID, "主控会话", "", "CASCADE_RUN_STATUS_IDLE", 0, "", 0, "2026-12-12T10:00:00Z", 0),
                    (self.SUB1_CID, "子代理1", "research", "CASCADE_RUN_STATUS_RUNNING", 0, self.MAIN_CID, 1, "2026-12-12T10:03:00Z", 0),
                    (self.SUB2_CID, "子代理2", "coder", "CASCADE_RUN_STATUS_IDLE", 0, self.MAIN_CID, 1, "2026-12-12T10:02:00Z", 0),
                    (self.SUB3_CID, "孙代理3", "reviewer", "CASCADE_RUN_STATUS_RUNNING", 1, self.SUB1_CID, 2, "2026-12-12T10:01:00Z", 1),
                    # Extra cycle edge: SUB3 claims MAIN as child? No, simulate cycle by having a child point to SUB1
                ],
            )
            # Explicitly test cycle where SUB3's child is SUB1 (already visited)
            con = sqlite3.connect(str(app_dir / "conversation_summaries.db"))
            con.execute(
                """
                UPDATE conversation_summaries
                SET parent_conversation_id = ?
                WHERE conversation_id = ?
                """,
                (self.SUB3_CID, self.MAIN_CID),
            )
            con.commit()
            con.close()

            self._write_transcript(
                app_dir,
                self.MAIN_CID,
                [
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-4-neon", "input_tokens": 100, "cache_read_tokens": 300, "output_tokens": 50}),
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-4-carbon", "input_tokens": 50, "cache_read_tokens": 50, "output_tokens": 20}),
                ],
            )
            self._write_transcript(
                app_dir,
                self.SUB1_CID,
                [
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-4-hydrogen", "input_tokens": 10, "cache_read_tokens": 90, "output_tokens": 20}),
                ],
            )
            self._write_transcript(
                app_dir,
                self.SUB2_CID,
                [
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-4-hydrogen", "input_tokens": 500, "cache_read_tokens": 1500, "output_tokens": 200}),
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-4-carbon", "input_tokens": 100, "cache_read_tokens": 100, "output_tokens": 40}),
                ],
            )
            self._write_transcript(
                app_dir,
                self.SUB3_CID,
                [
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-4-carbon", "input_tokens": 40, "cache_read_tokens": 160, "output_tokens": 30}),
                ],
            )
            # Fallback transcript without DB row
            self._write_transcript(
                app_dir,
                self.FALLBACK_CID,
                [
                    json.dumps({"type": "PLANNER_RESPONSE", "model": "gemini-4-neon", "input_tokens": 30, "cache_read_tokens": 70, "output_tokens": 10}),
                ],
            )

            token = "usage-secret-token"
            mod = _load_server_module(
                {
                    "ANTIGRAVITY_APP_DATA_DIR": tmp,
                    "BOARD_SIDECAR_ID": "agy-remote-usage-test",
                    "BOARD_BIND_HOST": "127.0.0.1",
                    "BOARD_PORT": "0",
                    "BOARD_ACCESS_TOKEN": token,
                }
            )

            # 1. Main + descendants summary (with cycle MAIN <- SUB3)
            summary = mod.get_conversation_usage_summary(self.MAIN_CID)
            self.assertIsNotNone(summary)
            assert summary is not None
            self.assertTrue(summary["is_subagent"])  # parent_conversation_id was set to SUB3_CID to form cycle
            self.assertEqual(summary["totals"]["subagent_count"], 3)
            self.assertEqual(summary["totals"]["session_count"], 4)
            self.assertEqual(summary["totals"]["turns"], 6)
            self.assertEqual(summary["totals"]["input_tokens"], 800)
            self.assertEqual(summary["totals"]["cache_read_tokens"], 2200)
            self.assertEqual(summary["totals"]["output_tokens"], 360)
            self.assertEqual(summary["totals"]["total_tokens"], 3360)
            self.assertAlmostEqual(summary["totals"]["cache_hit_rate"], round(2200 / 3000, 4))

            self.assertEqual(summary["roles"]["main"]["session_count"], 1)
            self.assertEqual(summary["roles"]["main"]["turns"], 2)
            self.assertEqual(summary["roles"]["main"]["total_tokens"], 570)
            self.assertEqual(summary["roles"]["subagents"]["session_count"], 3)
            self.assertEqual(summary["roles"]["subagents"]["turns"], 4)
            self.assertEqual(summary["roles"]["subagents"]["total_tokens"], 2790)

            # by_model: main first (neon 450, carbon 120), then subagent (hydrogen 2320, carbon 470)
            bm = summary["by_model"]
            self.assertEqual(
                [(x["role"], x["model"], x["session_count"], x["total_tokens"]) for x in bm],
                [
                    ("main", "gemini-4-neon", 1, 450),
                    ("main", "gemini-4-carbon", 1, 120),
                    ("subagent", "gemini-4-hydrogen", 2, 2320),
                    ("subagent", "gemini-4-carbon", 2, 470),
                ],
            )

            # subagents: running first (SUB1: 120), then by total_tokens desc (SUB2: 2440, SUB3 killed: 230)
            sas = summary["subagents"]
            self.assertEqual([x["id"] for x in sas], [self.SUB1_CID, self.SUB2_CID, self.SUB3_CID])
            self.assertEqual(sas[0]["status"], "running")
            self.assertFalse(sas[0]["killed"])
            self.assertEqual(sas[2]["status"], "killed")
            self.assertTrue(sas[2]["killed"])
            self.assertEqual(sas[2]["nesting_depth"], 2)

            # 2. Fallback without DB row
            fb = mod.get_conversation_usage_summary(self.FALLBACK_CID)
            self.assertIsNotNone(fb)
            assert fb is not None
            self.assertFalse(fb["is_subagent"])
            self.assertEqual(fb["totals"]["subagent_count"], 0)
            self.assertEqual(fb["totals"]["total_tokens"], 110)

            # 3. Missing altogether -> None
            self.assertIsNone(mod.get_conversation_usage_summary(self.MISSING_CID))

            # 4. HTTP GET /api/conversations/<cid>/usage
            httpd = mod.BoardHTTPServer(("127.0.0.1", 0), mod.BoardHandler)
            port = httpd.server_address[1]
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            auth_hdr = {"Authorization": f"Bearer {token}"}
            try:
                def req(path: str):
                    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    try:
                        conn.request("GET", path, headers=auth_hdr)
                        resp = conn.getresponse()
                        return resp.status, json.loads(resp.read().decode("utf-8"))
                    finally:
                        conn.close()

                st, body = req(f"/api/conversations/{self.MAIN_CID}/usage")
                self.assertEqual(st, 200)
                self.assertEqual(body["conversation_id"], self.MAIN_CID)
                self.assertEqual(body["totals"]["total_tokens"], 3360)

                st, _ = req("/api/conversations/not-a-uuid/usage")
                self.assertEqual(st, 400)

                st, _ = req(f"/api/conversations/{self.MISSING_CID}/usage")
                self.assertEqual(st, 404)
            finally:
                httpd.shutdown()
                httpd.server_close()


class TestCliProjectFiltering(unittest.TestCase):
    DESKTOP_PROJECT_ID = "11111111-1111-4111-8111-111111111111"
    DESKTOP_RUN_CID = "aaaaaaaa-1111-4111-8111-111111111111"
    DESKTOP_SUB_CID = "aaaaaaaa-2222-4111-8111-111111111111"
    DESKTOP_IDLE_CID = "aaaaaaaa-3333-4111-8111-111111111111"
    OUTSIDE_CID = "aaaaaaaa-4444-4111-8111-111111111111"
    NULL_META_CID = "aaaaaaaa-5555-4111-8111-111111111111"
    CLI_STD_CID = "bbbbbbbb-1111-4111-8111-111111111111"
    CLI_SUB_CID = "bbbbbbbb-2222-4111-8111-111111111111"
    CLI_LEGACY_CID = "bbbbbbbb-3333-4111-8111-111111111111"
    CLI_PROJ_ONLY_CID = "bbbbbbbb-4444-4111-8111-111111111111"

    def _create_full_db(self, app_dir: Path, rows: list[tuple]) -> None:
        db_path = app_dir / "conversation_summaries.db"
        con = sqlite3.connect(str(db_path))
        try:
            con.execute(
                """
                CREATE TABLE conversation_summaries (
                    conversation_id TEXT PRIMARY KEY,
                    title TEXT,
                    preview TEXT,
                    step_count INTEGER,
                    last_modified_time TEXT,
                    workspace_uris TEXT,
                    status TEXT,
                    source TEXT,
                    project_id TEXT,
                    parent_conversation_id TEXT,
                    not_fully_idle INTEGER,
                    killed INTEGER,
                    last_user_input_time TEXT
                )
                """
            )
            con.executemany(
                """
                INSERT INTO conversation_summaries (
                    conversation_id, title, preview, step_count, last_modified_time,
                    workspace_uris, status, source, project_id, parent_conversation_id,
                    not_fully_idle, killed, last_user_input_time
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
            con.commit()
        finally:
            con.close()

    def _write_projects(self, projects_dir: Path) -> None:
        projects_dir.mkdir(parents=True, exist_ok=True)
        (projects_dir / f"{self.DESKTOP_PROJECT_ID}.json").write_text(
            json.dumps({"id": self.DESKTOP_PROJECT_ID, "name": "Desktop App"}),
            encoding="utf-8",
        )
        (projects_dir / "default-cli-project.json").write_text(
            json.dumps({"id": "default-cli-project", "name": "CLI Project"}),
            encoding="utf-8",
        )
        (projects_dir / "outside-of-project.json").write_text(
            json.dumps({"id": "outside-of-project", "name": "Outside"}),
            encoding="utf-8",
        )

    def test_cli_sessions_and_project_are_excluded_while_desktop_preserved(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            app_dir = root / "antigravity"
            app_dir.mkdir(parents=True, exist_ok=True)
            projects_dir = root / "projects"
            self._write_projects(projects_dir)

            self._create_full_db(
                app_dir,
                [
                    (
                        self.DESKTOP_RUN_CID,
                        "Desktop Running",
                        "desktop running preview",
                        12,
                        "2026-12-16 10:10:00+00:00",
                        '["file:///Users/test/app"]',
                        "CASCADE_RUN_STATUS_RUNNING",
                        "",
                        self.DESKTOP_PROJECT_ID,
                        "",
                        0,
                        0,
                        "2026-12-16 10:09:00+00:00",
                    ),
                    (
                        self.DESKTOP_SUB_CID,
                        "Desktop Subagent",
                        "",
                        3,
                        "2026-12-16 10:10:05+00:00",
                        '["file:///Users/test/app"]',
                        "CASCADE_RUN_STATUS_RUNNING",
                        "",
                        self.DESKTOP_PROJECT_ID,
                        self.DESKTOP_RUN_CID,
                        0,
                        0,
                        "2026-12-16 10:10:01+00:00",
                    ),
                    (
                        self.DESKTOP_IDLE_CID,
                        "Desktop Idle",
                        "desktop idle preview",
                        8,
                        "2026-12-16 10:05:00+00:00",
                        '["file:///Users/test/app"]',
                        "CASCADE_RUN_STATUS_IDLE",
                        "",
                        self.DESKTOP_PROJECT_ID,
                        "",
                        0,
                        0,
                        "2026-12-16 10:04:00+00:00",
                    ),
                    (
                        self.OUTSIDE_CID,
                        "Outside Desktop",
                        "outside preview",
                        4,
                        "2026-12-16 10:03:00+00:00",
                        "",
                        "CASCADE_RUN_STATUS_IDLE",
                        "",
                        "outside-of-project",
                        "",
                        0,
                        0,
                        "2026-12-16 10:02:00+00:00",
                    ),
                    (
                        self.NULL_META_CID,
                        "Null Meta Desktop",
                        "null meta preview",
                        2,
                        "2026-12-16 10:02:00+00:00",
                        "",
                        "CASCADE_RUN_STATUS_IDLE",
                        None,
                        None,
                        "",
                        0,
                        0,
                        "2026-12-16 10:01:00+00:00",
                    ),
                    (
                        self.CLI_STD_CID,
                        "CLI Headless Session",
                        "cli headless preview",
                        15,
                        "2026-12-16 10:20:00+00:00",
                        '["file:///Users/test/workspace"]',
                        "CASCADE_RUN_STATUS_RUNNING",
                        "CORTEX_TRAJECTORY_SOURCE_CLI",
                        "default-cli-project",
                        "",
                        0,
                        0,
                        "2026-12-16 10:19:00+00:00",
                    ),
                    (
                        self.CLI_SUB_CID,
                        "CLI Headless Subagent",
                        "",
                        4,
                        "2026-12-16 10:20:05+00:00",
                        '["file:///Users/test/workspace"]',
                        "CASCADE_RUN_STATUS_RUNNING",
                        "CORTEX_TRAJECTORY_SOURCE_CLI",
                        "default-cli-project",
                        self.CLI_STD_CID,
                        0,
                        0,
                        "2026-12-16 10:20:01+00:00",
                    ),
                    (
                        self.CLI_LEGACY_CID,
                        "Legacy CLI Session",
                        "legacy cli preview",
                        6,
                        "2026-12-16 10:18:00+00:00",
                        '["file:///tmp"]',
                        "CASCADE_RUN_STATUS_IDLE",
                        "CORTEX_TRAJECTORY_SOURCE_CLI",
                        "",
                        "",
                        0,
                        0,
                        "2026-12-16 10:17:00+00:00",
                    ),
                    (
                        self.CLI_PROJ_ONLY_CID,
                        "CLI Project Empty Source",
                        "cli proj only",
                        5,
                        "2099-01-01 00:00:00+00:00",
                        "",
                        "CASCADE_RUN_STATUS_IDLE",
                        "",
                        "default-cli-project",
                        "",
                        0,
                        0,
                        "2099-01-01 00:00:00+00:00",
                    ),
                ],
            )

            token = "cli-filter-test-token"
            mod = _load_server_module(
                {
                    "ANTIGRAVITY_APP_DATA_DIR": str(app_dir),
                    "BOARD_SIDECAR_ID": "agy-remote-cli-filter-test",
                    "BOARD_BIND_HOST": "127.0.0.1",
                    "BOARD_PORT": "0",
                    "BOARD_ACCESS_TOKEN": token,
                }
            )
            mod.PROJECTS_DIR = projects_dir
            mod.fetch_ls_annotations_map = lambda include_archived=False: {}
            # Pin baseline earlier than desktop idle sessions so unread counting is deterministic
            mod.DATA_DIR.mkdir(parents=True, exist_ok=True)
            mod.READ_STATE_PATH.write_text(
                json.dumps({"baseline_ts": 1.0, "seen": {}, "forced_unread": []}),
                encoding="utf-8",
            )
            mod._READ_STATE_CACHE = None

            # 1. Default conversation listing excludes all CLI sessions & CLI Project
            data = mod.list_projects_and_conversations(limit=50)
            returned_ids = {c["id"] for c in data["conversations"]}
            self.assertEqual(
                returned_ids,
                {
                    self.DESKTOP_RUN_CID,
                    self.DESKTOP_IDLE_CID,
                    self.OUTSIDE_CID,
                    self.NULL_META_CID,
                },
            )
            self.assertEqual(data["total_running"], 1)
            self.assertEqual(data["total_unread"], 3)

            by_id = {c["id"]: c for c in data["conversations"]}
            self.assertEqual(by_id[self.DESKTOP_RUN_CID]["subagent_count"], 1)
            self.assertEqual(by_id[self.DESKTOP_RUN_CID]["running_subagent_count"], 1)

            project_ids = [p["id"] for p in data["projects"]]
            self.assertNotIn("default-cli-project", project_ids)
            self.assertIn(self.DESKTOP_PROJECT_ID, project_ids)
            self.assertIn("outside-of-project", project_ids)

            # 2. Explicit CLI project filter or include_subagents still excludes CLI rows
            cli_only = mod.list_projects_and_conversations(
                project_id="default-cli-project", include_subagents=True, limit=50
            )
            self.assertEqual(cli_only["conversations"], [])
            self.assertEqual(cli_only["total_matched"], 0)
            self.assertNotIn("default-cli-project", [p["id"] for p in cli_only["projects"]])

            with_subs = mod.list_projects_and_conversations(include_subagents=True, limit=50)
            self.assertEqual(
                {c["id"] for c in with_subs["conversations"]},
                {
                    self.DESKTOP_RUN_CID,
                    self.DESKTOP_SUB_CID,
                    self.DESKTOP_IDLE_CID,
                    self.OUTSIDE_CID,
                    self.NULL_META_CID,
                },
            )

            # 3. Watcher SQL excludes CLI sessions (including CLI subagents)
            watcher_ids = {r[0] for r in mod._fetch_watcher_summary_rows(limit=120)}
            self.assertEqual(
                watcher_ids,
                {
                    self.DESKTOP_RUN_CID,
                    self.DESKTOP_SUB_CID,
                    self.DESKTOP_IDLE_CID,
                    self.OUTSIDE_CID,
                    self.NULL_META_CID,
                },
            )

            # 4. _mark_all_read ignores future-timestamped CLI idle rows
            before_mark = time.time()
            mod._mark_all_read()
            st = mod._load_read_state()
            self.assertLess(st["baseline_ts"], before_mark + 60.0)

            # 5. End-to-end HTTP GET /api/conversations matches
            httpd = mod.BoardHTTPServer(("127.0.0.1", 0), mod.BoardHandler)
            port = httpd.server_address[1]
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                try:
                    conn.request(
                        "GET",
                        "/api/conversations?limit=50",
                        headers={"Authorization": f"Bearer {token}"},
                    )
                    resp = conn.getresponse()
                    self.assertEqual(resp.status, 200)
                    body = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(
                        {c["id"] for c in body["conversations"]},
                        {
                            self.DESKTOP_RUN_CID,
                            self.DESKTOP_IDLE_CID,
                            self.OUTSIDE_CID,
                            self.NULL_META_CID,
                        },
                    )
                    self.assertNotIn(
                        "default-cli-project", [p["id"] for p in body["projects"]]
                    )
                finally:
                    conn.close()
            finally:
                httpd.shutdown()
                httpd.server_close()


if __name__ == "__main__":
    unittest.main()
