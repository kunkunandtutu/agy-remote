#!/usr/bin/env python3
"""Focused contract tests for AGY transcript tool refs, pairing and todos."""

from __future__ import annotations

import http.client
import importlib.util
import json
import os
import tempfile
import threading
import time
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent
SERVER_PATH = REPO_ROOT / "server" / "server.py"
CID = "11111111-1111-4111-8111-111111111111"
OTHER_CID = "22222222-2222-4222-8222-222222222222"


def _load_server_module(env_overrides: dict[str, str]):
    old_env = {}
    for k, v in env_overrides.items():
        old_env[k] = os.environ.get(k)
        os.environ[k] = v
    try:
        mod_name = f"agy_remote_tool_contract_{time.time_ns()}"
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


class TestServerToolContract(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.brain_dir = Path(self._tmp.name) / "brain"
        self.brain_dir.mkdir(parents=True)
        self.server = _load_server_module(
            {
                "ANTIGRAVITY_APP_DATA_DIR": self._tmp.name,
                "BOARD_SIDECAR_ID": "agy-remote-tool-test",
                "BOARD_BIND_HOST": "127.0.0.1",
                "BOARD_PORT": "0",
                "BOARD_ACCESS_TOKEN": "",
            }
        )
        self.server.BRAIN_DIR = self.brain_dir

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _write_transcript(
        self,
        records: list[dict],
        full_records: list[dict] | None = None,
        cid: str = CID,
    ) -> Path:
        logs = self.brain_dir / cid / ".system_generated" / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        tpath = logs / "transcript.jsonl"
        tpath.write_text(
            "\n".join(json.dumps(rec, ensure_ascii=False) for rec in records),
            encoding="utf-8",
        )
        if full_records is not None:
            (logs / "transcript_full.jsonl").write_text(
                "\n".join(json.dumps(rec, ensure_ascii=False) for rec in full_records),
                encoding="utf-8",
            )
        return tpath

    @staticmethod
    def _planner(step: int, tool_calls: list[dict], content: str = "", **extra) -> dict:
        rec = {
            "type": "PLANNER_RESPONSE",
            "step_index": step,
            "created_at": f"2026-12-25T00:00:{step:02d}Z",
            "content": content,
            "thinking": "",
            "tool_calls": tool_calls,
            "model": "gemini-4-neon-high",
            "input_tokens": 10,
            "cache_read_tokens": 20,
            "output_tokens": 5,
            "status": "DONE",
        }
        rec.update(extra)
        return rec

    @staticmethod
    def _generic(step: int, content: str = "", error: str = "", **extra) -> dict:
        rec = {
            "type": "GENERIC",
            "step_index": step,
            "created_at": f"2026-12-25T00:00:{step:02d}Z",
            "content": content,
            "status": "ERROR" if error else "DONE",
        }
        if error:
            rec["error"] = error
        rec.update(extra)
        return rec

    def _assistant_items(self, items: list[dict]) -> list[dict]:
        return [it for it in items if it.get("kind") == "assistant"]

    def test_silent_tool_turns_preserve_steps_pairs_and_refs(self) -> None:
        long_args = {"Path": "a.py", "Pad": "x" * 620}
        long_content = "c" * 1700
        long_error = "e" * 900
        self._write_transcript(
            [
                self._planner(1, [{"name": "read_file", "args": long_args}]),
                self._generic(2, long_content),
                self._planner(
                    3,
                    [{"name": "run_command", "args": {"CommandLine": "echo hi"}}],
                    content="   ",
                ),
                self._generic(4, content="failed", error=long_error),
                self._planner(
                    5,
                    [{"name": "edit_file", "args": {"Path": "b.py", "Replacement": "y"}}],
                    content="",
                ),
                self._generic(6, "edited"),
            ]
        )
        items, _, _ = self.server._parse_transcript_items(CID)
        assistants = self._assistant_items(items)
        self.assertEqual(len(assistants), 1)
        node = assistants[0]
        calls = node["tool_calls"]
        results = node["tool_results"]
        self.assertEqual([c["step_index"] for c in calls], [1, 3, 5])
        self.assertEqual([r["step_index"] for r in results], [2, 4, 6])

        self.assertEqual(calls[0]["pair_id"], results[0]["pair_id"])
        self.assertEqual(calls[1]["pair_id"], results[1]["pair_id"])
        self.assertEqual(calls[2]["pair_id"], results[2]["pair_id"])
        self.assertEqual(len({c["pair_id"] for c in calls}), 3)

        self.assertIn("已截断，原长", calls[0]["args"])
        self.assertIn("args_ref", calls[0])
        self.assertNotIn("args_ref", calls[1])
        self.assertIn("已截断，原长", results[0]["content"])
        self.assertIn("content_ref", results[0])
        self.assertIn("已截断，原长", results[1]["error"])
        self.assertIn("error_ref", results[1])
        self.assertNotIn("content_ref", results[2])

        status, body = self.server.get_tool_text(CID, calls[0]["args_ref"])
        self.assertEqual(status, 200)
        self.assertEqual(set(body), {"text", "truncated"})
        self.assertEqual(json.loads(body["text"]), long_args)
        self.assertFalse(body["truncated"])

        status, body = self.server.get_tool_text(CID, results[0]["content_ref"])
        self.assertEqual(status, 200)
        self.assertEqual(body["text"], long_content)
        self.assertFalse(body["truncated"])

        status, body = self.server.get_tool_text(CID, results[1]["error_ref"])
        self.assertEqual(status, 200)
        self.assertEqual(body["text"], long_error)
        self.assertFalse(body["truncated"])

    def test_unreliable_pairing_and_ask_question_are_not_cross_paired(self) -> None:
        ask_questions = json.dumps(
            [{"question": "继续吗？", "options": ["是", "否"]}], ensure_ascii=False
        )
        self._write_transcript(
            [
                # Only one GENERIC follows two calls: do not guess.
                self._planner(
                    10,
                    [
                        {"name": "read_file", "args": {"Path": "a"}},
                        {"name": "run_command", "args": {"CommandLine": "ls"}},
                    ],
                ),
                self._generic(11, "only one result"),
                {"type": "ERROR_MESSAGE", "step_index": 12, "error": "boom"},
                # Parallel calls are never guessed, including ask_question.
                self._planner(
                    20,
                    [
                        {"name": "update_focus", "args": {"focus": "x"}},
                        {"name": "ask_question", "args": {"questions": ask_questions}},
                    ],
                ),
                self._generic(21, "focus updated"),
                self._generic(22, "denied", error="question unavailable"),
                # Error instead of GENERIC: no pairing.
                self._planner(30, [{"name": "read_file", "args": {"Path": "c"}}]),
                {"type": "ERROR_MESSAGE", "step_index": 31, "error": "interrupted"},
                # Single ask_question is also excluded from pair_id.
                self._planner(40, [{"name": "ask_question", "args": {"questions": ask_questions}}]),
                self._generic(41, "denied", error="question unavailable"),
            ]
        )
        items, _, _ = self.server._parse_transcript_items(CID)
        assistants = self._assistant_items(items)
        self.assertEqual(len(assistants), 4)

        first_calls = assistants[0]["tool_calls"]
        self.assertEqual([c["step_index"] for c in first_calls], [10, 10])
        self.assertTrue(all("pair_id" not in c for c in first_calls))
        first_results = assistants[0]["tool_results"]
        self.assertEqual(len(first_results), 1)
        self.assertNotIn("pair_id", first_results[0])

        second_calls = assistants[1]["tool_calls"]
        self.assertEqual(second_calls[0]["name"], "update_focus")
        self.assertEqual(second_calls[1]["name"], "ask_question")
        self.assertTrue(all("pair_id" not in c for c in second_calls))
        second_results = assistants[1]["tool_results"]
        self.assertEqual([r["step_index"] for r in second_results], [21, 22])
        self.assertTrue(all("pair_id" not in r for r in second_results))
        self.assertEqual(assistants[1]["ask_questions"][0]["answer_text"], "")

        third_calls = assistants[2]["tool_calls"]
        self.assertEqual([c["step_index"] for c in third_calls], [30])
        self.assertNotIn("pair_id", third_calls[0])
        self.assertTrue(any(it.get("kind") == "error" for it in items))

        fourth_calls = assistants[3]["tool_calls"]
        self.assertEqual(fourth_calls[0]["name"], "ask_question")
        self.assertNotIn("pair_id", fourth_calls[0])
        self.assertNotIn("pair_id", assistants[3]["tool_results"][0])

    def test_todo_progress_and_existing_system_checkpoint_stay(self) -> None:
        steps = [
            {"status": "done", "title": "已完成项"},
            {"status": "completed", "text": "文本项"},
            {"status": "in_progress", "title": "进行中项"},
            {"status": "pending", "title": "待办项"},
            {"status": "failed", "title": "失败项"},
        ]
        self._write_transcript(
            [
                {
                    "type": "SYSTEM_MESSAGE",
                    "step_index": 0,
                    "created_at": "2026-12-25T00:00:00Z",
                    "content": "系统异步通知：后台任务完成",
                    "status": "DONE",
                },
                self._planner(
                    1,
                    [
                        {
                            "name": "update_steps",
                            "args": {"steps": json.dumps(steps, ensure_ascii=False)},
                        },
                        {"name": "read_file", "args": {"Path": "a"}},
                    ],
                ),
                self._generic(2, "updated steps"),
                self._generic(3, "file content"),
                {
                    "type": "CHECKPOINT",
                    "step_index": 4,
                    "created_at": "2026-12-25T00:00:04Z",
                    "content": "Resuming from a compaction",
                    "status": "DONE",
                },
            ]
        )
        items, _, _ = self.server._parse_transcript_items(CID)
        system_items = [
            it for it in items if it.get("kind") == "system" and it.get("step_index") == 0
        ]
        self.assertEqual(len(system_items), 1)
        self.assertNotIn("event_type", system_items[0])
        checkpoints = [it for it in items if it.get("kind") == "checkpoint"]
        self.assertEqual(len(checkpoints), 1)

        todo_items = [
            it for it in items if it.get("kind") == "system" and it.get("event_type") == "todo"
        ]
        self.assertEqual(len(todo_items), 1)
        todo_item = todo_items[0]
        self.assertEqual(todo_item["step_index"], 1)
        self.assertEqual(
            todo_item["todos"],
            [
                {"text": "已完成项", "status": "completed"},
                {"text": "文本项", "status": "completed"},
                {"text": "进行中项", "status": "in_progress"},
                {"text": "待办项", "status": "pending"},
                {"text": "失败项", "status": "failed"},
            ],
        )
        self.assertTrue(todo_item["content"].startswith("待办：\n"))
        self.assertIn("[x] 已完成项", todo_item["content"])
        self.assertIn("[x] 文本项", todo_item["content"])
        self.assertIn("[~] 进行中项", todo_item["content"])
        self.assertIn("[ ] 待办项", todo_item["content"])
        self.assertIn("[!] 失败项", todo_item["content"])

        assistant = self._assistant_items(items)[0]
        self.assertEqual([c["step_index"] for c in assistant["tool_calls"]], [1, 1])
        self.assertTrue(all("pair_id" not in c for c in assistant["tool_calls"]))

    def test_legacy_system_message_without_status_is_preserved(self) -> None:
        self._write_transcript(
            [
                {
                    "type": "SYSTEM_MESSAGE",
                    "step_index": 0,
                    "created_at": "2026-12-25T00:00:00Z",
                    "content": "旧的系统消息",
                },
                self._generic(1, "ok"),
            ]
        )
        items, _, _ = self.server._parse_transcript_items(CID)
        system_items = [it for it in items if it.get("kind") == "system"]
        self.assertEqual(len(system_items), 1)
        self.assertEqual(system_items[0]["content"], "旧的系统消息")
        self.assertNotIn("event_type", system_items[0])

    def test_update_steps_tolerates_non_json_yaml_input(self) -> None:
        self.assertEqual(self.server._parse_update_steps('[{"title":"A"}]'), [{"title": "A"}])
        self.assertEqual(self.server._parse_update_steps([{"title": "A"}]), [{"title": "A"}])
        for invalid in (
            "- status: done\n  title: A\n  broken: [",
            "not json or yaml {{",
            {"steps": []},
            None,
            123,
        ):
            self.assertEqual(self.server._parse_update_steps(invalid), [])

        self._write_transcript(
            [
                self._planner(
                    1,
                    [
                        {
                            "name": "update_steps",
                            "args": {"steps": "not json or yaml: [[["},
                        },
                        {"name": "update_steps", "args": "garbage args"},
                    ],
                    content="still here",
                ),
                self._generic(2, "ok"),
            ]
        )
        items, _, _ = self.server._parse_transcript_items(CID)
        assistant = self._assistant_items(items)[0]
        self.assertEqual(assistant["content"], "still here")
        self.assertEqual(assistant["tool_calls"][1]["name"], "update_steps")
        self.assertFalse(any(it.get("event_type") == "todo" for it in items))

    def test_malformed_tool_args_and_non_object_transcript_lines_do_not_crash(self) -> None:
        logs = self.brain_dir / CID / ".system_generated" / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        lines = [
            json.dumps([], ensure_ascii=False),
            json.dumps(
                self._planner(
                    1,
                    [
                        {"name": "ask_question", "args": "not-an-object"},
                        {"name": "update_steps", "args": "garbage"},
                    ],
                    content="visible",
                ),
                ensure_ascii=False,
            ),
            "{broken json",
            json.dumps(self._generic(2, "ok"), ensure_ascii=False),
        ]
        (logs / "transcript.jsonl").write_text("\n".join(lines), encoding="utf-8")
        items, _, _ = self.server._parse_transcript_items(CID)
        assistant = self._assistant_items(items)[0]
        self.assertEqual(assistant["content"], "visible")
        self.assertEqual(
            [c["name"] for c in assistant["tool_calls"]],
            ["ask_question", "update_steps"],
        )
        self.assertFalse(any(it.get("event_type") == "todo" for it in items))

    def test_todo_falls_back_to_full_record_when_transcript_truncated(self) -> None:
        transcript_steps = '[{"status":"done","title":"A"},{"status":"pending","title":"<truncated 10 bytes>'
        full_steps = [
            {"status": "done", "title": "A"},
            {"status": "pending", "title": "B"},
        ]
        transcript_records = [
            self._planner(
                1,
                [{"name": "update_steps", "args": {"steps": transcript_steps}}],
                truncated_fields=["tool_calls"],
            ),
            self._generic(2, "ok"),
        ]
        full_records = [
            self._planner(
                1,
                [{"name": "update_steps", "args": {"steps": full_steps}}],
            ),
            self._generic(2, "ok"),
        ]
        self._write_transcript(transcript_records, full_records)
        items, _, _ = self.server._parse_transcript_items(CID)
        call = self._assistant_items(items)[0]["tool_calls"][0]
        status, body = self.server.get_tool_text(CID, call["args_ref"])
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body["text"])["steps"], full_steps)
        todo_items = [it for it in items if it.get("event_type") == "todo"]
        self.assertEqual(len(todo_items), 1)
        self.assertEqual(
            todo_items[0]["todos"],
            [
                {"text": "A", "status": "completed"},
                {"text": "B", "status": "pending"},
            ],
        )

    def test_short_upstream_truncation_and_parallel_ask_denial(self) -> None:
        calls = [
            {"name": "read_file", "args": {"path": "a"}},
            {"name": "ask_question", "args": {"questions": '[{"question":"go?","options":["yes","no"]}]'}},
        ]
        self._write_transcript(
            [
                self._planner(1, calls),
                self._generic(2, "<truncated 20 bytes>", error="short", truncated_fields=["error"]),
                self._generic(3, self.server.ASK_DENY_MARKER),
            ]
        )
        items, _, _ = self.server._parse_transcript_items(CID)
        row = self._assistant_items(items)[0]
        question = row["ask_questions"][0]
        self.assertTrue(question["intercepted"])
        self.assertEqual(question["answer_text"], "")
        result = row["tool_results"][0]
        for key in ("content_ref", "error_ref"):
            self.assertTrue(self.server.get_tool_text(CID, result[key])[1]["truncated"])

    def test_tool_text_uses_full_record_and_reports_incomplete_source(self) -> None:
        full_args = {"CommandLine": "echo " + "x" * 700}
        transcript_args = {"CommandLine": "echo " + "y" * 700 + "<truncated 40 bytes>"}
        full_content = (
            "head"
            + "<truncated 500 of 5000 bytes from the middle of the output>"
            + "tail"
        )
        full_error = "err " * 250
        transcript_records = [
            self._planner(
                1,
                [{"name": "run_command", "args": transcript_args}],
                truncated_fields=["tool_calls"],
            ),
            self._generic(
                2,
                "x" * 1700,
                truncated_fields=["content"],
            ),
            self._generic(3, "failed", error="e" * 850, truncated_fields=["error"]),
        ]
        full_records = [
            self._planner(1, [{"name": "run_command", "args": full_args}]),
            self._generic(2, full_content),
            self._generic(3, "failed", error=full_error),
        ]
        self._write_transcript(transcript_records, full_records)
        items, _, _ = self.server._parse_transcript_items(CID)
        assistant = self._assistant_items(items)[0]
        args_ref = assistant["tool_calls"][0]["args_ref"]
        content_ref = assistant["tool_results"][0]["content_ref"]
        error_ref = assistant["tool_results"][1]["error_ref"]

        status, body = self.server.get_tool_text(CID, args_ref)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body["text"]), full_args)
        self.assertFalse(body["truncated"])

        status, body = self.server.get_tool_text(CID, content_ref)
        self.assertEqual(status, 200)
        self.assertEqual(body["text"], full_content)
        self.assertTrue(body["truncated"])

        status, body = self.server.get_tool_text(CID, error_ref)
        self.assertEqual(status, 200)
        self.assertEqual(body["text"], full_error)
        self.assertFalse(body["truncated"])

    def test_tool_text_stream_skips_malformed_full_lines(self) -> None:
        transcript_records = [
            self._planner(
                1,
                [{"name": "run_command", "args": {"CommandLine": "short"}}],
                truncated_fields=["tool_calls"],
            ),
            self._generic(2, "ok"),
        ]
        self._write_transcript(transcript_records)
        logs = self.brain_dir / CID / ".system_generated" / "logs"
        full_records = [
            "{not valid json",
            json.dumps(
                self._planner(
                    1,
                    [{"name": "run_command", "args": {"CommandLine": "x" * 900}}],
                ),
                ensure_ascii=False,
            ),
            json.dumps(self._generic(2, "ok"), ensure_ascii=False),
        ]
        (logs / "transcript_full.jsonl").write_text(
            "\n".join(full_records), encoding="utf-8"
        )
        items, _, _ = self.server._parse_transcript_items(CID)
        assistant = self._assistant_items(items)[0]
        args_ref = assistant["tool_calls"][0]["args_ref"]
        status, body = self.server.get_tool_text(CID, args_ref)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body["text"])["CommandLine"], "x" * 900)
        self.assertFalse(body["truncated"])

    def test_tool_text_rejects_ask_question_ref(self) -> None:
        ask_questions = json.dumps(
            [{"question": "继续吗？", "options": ["是", "否"]}], ensure_ascii=False
        )
        self._write_transcript(
            [
                self._planner(
                    1, [{"name": "ask_question", "args": {"questions": ask_questions}}]
                ),
                self._generic(2, "denied", error="question unavailable"),
            ]
        )
        items, _, _ = self.server._parse_transcript_items(CID)
        assistant = self._assistant_items(items)[0]
        self.assertNotIn("args_ref", assistant["tool_calls"][0])
        self.assertNotIn("pair_id", assistant["tool_calls"][0])
        self.assertEqual(self.server.get_tool_text(CID, "tc:0:1:args:0")[0], 404)

    def test_tool_text_without_full_record_marks_truncated_and_rejects_bad_refs(self) -> None:
        transcript_records = [
            self._planner(
                1,
                [{"name": "run_command", "args": {"CommandLine": "z" * 700}}],
                truncated_fields=["tool_calls"],
            ),
            self._generic(2, "q" * 1700, truncated_fields=["content"]),
        ]
        self._write_transcript(transcript_records)
        items, _, _ = self.server._parse_transcript_items(CID)
        assistant = self._assistant_items(items)[0]
        args_ref = assistant["tool_calls"][0]["args_ref"]
        content_ref = assistant["tool_results"][0]["content_ref"]

        status, body = self.server.get_tool_text(CID, args_ref)
        self.assertEqual(status, 200)
        self.assertIn("z" * 700, body["text"])
        self.assertTrue(body["truncated"])

        status, body = self.server.get_tool_text(CID, content_ref)
        self.assertEqual(status, 200)
        self.assertIn("q" * 1700, body["text"])
        self.assertTrue(body["truncated"])

        # Ref cannot escape the conversation or select another record/field shape.
        self.assertEqual(self.server.get_tool_text(CID, "../../etc/passwd")[0], 400)
        self.assertEqual(self.server.get_tool_text(CID, "tc:0:1:args")[0], 400)
        self.assertEqual(self.server.get_tool_text(CID, "tc:0:1:args:0:extra")[0], 400)
        self.assertEqual(self.server.get_tool_text("../../etc", args_ref)[0], 400)
        self.assertEqual(self.server.get_tool_text(CID, "tc:99:1:args:0")[0], 404)
        self.assertEqual(self.server.get_tool_text(CID, "tc:0:999:args:0")[0], 404)
        self.assertEqual(self.server.get_tool_text(CID, "tc:0:1:content")[0], 404)
        self.assertEqual(self.server.get_tool_text(CID, "tc:1:2:args:0")[0], 404)

    def test_pagination_slicing_includes_todos_without_changing_mechanism(self) -> None:
        self._write_transcript(
            [
                self._planner(
                    1,
                    [
                        {
                            "name": "update_steps",
                            "args": {"steps": '[{"status":"pending","title":"任务"}]'},
                        }
                    ],
                ),
                self._generic(2, "ok"),
                {
                    "type": "USER_INPUT",
                    "step_index": 3,
                    "created_at": "2026-12-25T00:00:03Z",
                    "content": "hello",
                    "source": "USER_EXPLICIT",
                },
            ]
        )
        patches = (
            mock.patch.object(self.server, "DB_PATH", Path(self._tmp.name) / "none.db"),
            mock.patch.object(self.server, "load_projects_map", return_value={}),
            mock.patch.object(
                self.server, "call_conversation_service", return_value=({}, None)
            ),
            mock.patch.object(self.server, "_is_cid_watched", return_value=False),
            mock.patch.object(
                self.server,
                "_load_read_state",
                return_value={"forced_unread": set(), "baseline_ts": 0.0, "seen": {}},
            ),
        )
        with patches[0], patches[1], patches[2], patches[3], patches[4]:
            detail = self.server.get_conversation_detail(CID, limit=2)
        self.assertIsNotNone(detail)
        self.assertEqual(detail["total_items"], 3)
        self.assertEqual(len(detail["items"]), 2)
        self.assertEqual(detail["start_index"], 1)
        self.assertTrue(detail["has_more"])
        self.assertEqual([it["idx"] for it in detail["items"]], [1, 2])
        self.assertEqual(detail["items"][0]["event_type"], "todo")
        self.assertEqual(detail["items"][1]["kind"], "user")
        with patches[0], patches[1], patches[2], patches[3], patches[4]:
            first_page = self.server.get_conversation_detail(
                CID, limit=2, before_index=detail["start_index"]
            )
        self.assertIsNotNone(first_page)
        self.assertEqual(first_page["items"][-1]["idx"], detail["start_index"] - 1)


class TestToolTextHttpAndStatic(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.token = "tool-contract-secret-token-123456"
        self.server = _load_server_module(
            {
                "ANTIGRAVITY_APP_DATA_DIR": self.tmpdir.name,
                "BOARD_SIDECAR_ID": "agy-remote-tool-http-test",
                "BOARD_BIND_HOST": "127.0.0.1",
                "BOARD_PORT": "0",
                "BOARD_ACCESS_TOKEN": self.token,
            }
        )
        self.httpd = self.server.BoardHTTPServer(
            ("127.0.0.1", 0), self.server.BoardHandler
        )
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmpdir.cleanup()

    def _req(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: dict | None = None,
    ):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            raw = resp.read()
            return resp.status, dict(resp.getheaders()), raw
        finally:
            conn.close()

    def _write_transcript(self, records: list[dict]) -> None:
        logs = (
            self.server.BRAIN_DIR
            / CID
            / ".system_generated"
            / "logs"
        )
        logs.mkdir(parents=True, exist_ok=True)
        (logs / "transcript.jsonl").write_text(
            "\n".join(json.dumps(rec, ensure_ascii=False) for rec in records),
            encoding="utf-8",
        )

    def test_tool_text_http_auth_and_conversation_isolation(self) -> None:
        long_args = {"CommandLine": "echo " + "x" * 620}
        long_content = "z" * 1700
        self._write_transcript(
            [
                {
                    "type": "PLANNER_RESPONSE",
                    "step_index": 1,
                    "created_at": "2026-12-25T00:00:01Z",
                    "content": "",
                    "thinking": "",
                    "tool_calls": [{"name": "run_command", "args": long_args}],
                    "status": "DONE",
                },
                {
                    "type": "GENERIC",
                    "step_index": 2,
                    "created_at": "2026-12-25T00:00:02Z",
                    "content": long_content,
                    "status": "DONE",
                },
            ]
        )
        items, _, _ = self.server._parse_transcript_items(CID)
        assistant = [it for it in items if it.get("kind") == "assistant"][0]
        args_ref = assistant["tool_calls"][0]["args_ref"]
        content_ref = assistant["tool_results"][0]["content_ref"]
        auth_hdr = {"Authorization": f"Bearer {self.token}"}
        args_path = (
            f"/api/conversations/{CID}/tool-text?"
            + urllib.parse.urlencode({"ref": args_ref})
        )
        content_path = (
            f"/api/conversations/{CID}/tool-text?"
            + urllib.parse.urlencode({"ref": content_ref})
        )

        # Protected endpoint requires auth.
        st, _, _ = self._req("GET", args_path)
        self.assertEqual(st, 401)
        st, _, _ = self._req(
            "GET", args_path, headers={"Authorization": "Bearer wrong-token"}
        )
        self.assertEqual(st, 401)

        # Bearer auth returns full text for the referencing conversation only.
        st, _, raw = self._req("GET", args_path, headers=auth_hdr)
        self.assertEqual(st, 200)
        data = json.loads(raw)
        self.assertEqual(set(data), {"text", "truncated"})
        self.assertEqual(json.loads(data["text"]), long_args)
        self.assertFalse(data["truncated"])

        st, _, raw = self._req("GET", content_path, headers=auth_hdr)
        self.assertEqual(st, 200)
        data = json.loads(raw)
        self.assertEqual(data["text"], long_content)
        self.assertFalse(data["truncated"])

        # Cookie auth follows the existing login session boundary.
        st, hdrs, _ = self._req(
            "POST",
            "/api/auth/login",
            body=json.dumps({"token": self.token}).encode(),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(st, 200)
        cookie_pair = hdrs.get("Set-Cookie", "").split(";", 1)[0]
        self.assertIn("agy_remote_token=", cookie_pair)
        st, _, raw = self._req(
            "GET", content_path, headers={"Cookie": cookie_pair}
        )
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(raw)["text"], long_content)

        # Bad refs / paths stay rejected and refs never cross conversations.
        st, _, _ = self._req(
            "GET",
            f"/api/conversations/{CID}/tool-text?ref=not-a-ref",
            headers=auth_hdr,
        )
        self.assertEqual(st, 400)
        st, _, _ = self._req(
            "GET",
            f"/api/conversations/not-a-uuid/tool-text?ref={urllib.parse.quote(args_ref)}",
            headers=auth_hdr,
        )
        self.assertEqual(st, 400)
        st, _, _ = self._req(
            "GET",
            f"/api/conversations/..%2F..%2Fetc/tool-text?ref={urllib.parse.quote(args_ref)}",
            headers=auth_hdr,
        )
        self.assertEqual(st, 400)
        st, _, _ = self._req(
            "GET",
            f"/api/conversations/{OTHER_CID}/tool-text?ref={urllib.parse.quote(args_ref)}",
            headers=auth_hdr,
        )
        self.assertEqual(st, 404)

    def test_process_js_static_is_public_like_app_js(self) -> None:
        web_dir = Path(self.tmpdir.name) / "web"
        web_dir.mkdir(parents=True)
        (web_dir / "app.js").write_text("export const app = 1;\n", encoding="utf-8")
        (web_dir / "process.js").write_text(
            "export const process = 2;\n", encoding="utf-8"
        )
        with mock.patch.object(self.server, "WEB_DIR", web_dir):
            st, hdrs, raw = self._req("GET", "/process.js?v=20261225-task-icons")
            self.assertEqual(st, 200)
            self.assertEqual(raw, b"export const process = 2;\n")
            self.assertIn("application/javascript", hdrs.get("Content-Type", ""))
            self.assertEqual(hdrs.get("Cache-Control"), "no-cache")

            st, hdrs, raw = self._req("GET", "/app.js")
            self.assertEqual(st, 200)
            self.assertEqual(raw, b"export const app = 1;\n")

        # Static modules stay public; API data remains token-protected.
        st, _, _ = self._req("GET", "/api/conversations")
        self.assertEqual(st, 401)


if __name__ == "__main__":
    unittest.main()
