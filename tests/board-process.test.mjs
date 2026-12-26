import test from "node:test";
import assert from "node:assert/strict";
import { clearActivityRenderCache, conversationRows, renderActivity, renderNotice } from "../server/web/process.js";

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

const renderMarkdown = (md) => `<p>${escapeHtml(md)}</p>`;

const renderCopyButton = (text, opts = {}) =>
  `<button type="button" class="copy-btn" data-copy-label="${escapeHtml(opts.ariaLabel || "复制")}">${escapeHtml(opts.ariaLabel || "复制")}</button>`;

const renderOpts = { escapeHtml, renderMarkdown, renderCopyButton };

test("running turn expands current activities and completed history collapses", () => {
  const items = [
    { kind: "user", idx: 0, step_index: 0, content: "old" },
    {
      kind: "assistant", idx: 1, step_index: 1, content: "", thinking: "old thought",
      tool_calls: [{ name: "read_file", args: "a", step_index: 2 }], tool_results: [],
    },
    { kind: "user", idx: 2, step_index: 3, content: "new" },
    {
      kind: "assistant", idx: 3, step_index: 4, content: "中间进展", thinking: "new thought",
      tool_calls: [{ name: "run_command", args: "ls", step_index: 5, pair_id: "p1" }],
      tool_results: [{ step_index: 6, pair_id: "p1", content: "ok", error: "" }],
    },
    { kind: "assistant", idx: 4, step_index: 7, content: "最终答复", thinking: "", tool_calls: [], tool_results: [] },
  ];

  const running = conversationRows(items, true);
  const activitiesRunning = running.filter((r) => r.kind === "activity");
  assert.equal(activitiesRunning.length, 2);
  assert.equal(activitiesRunning[0].expanded, false, "history before the current user turn stays collapsed");
  assert.equal(activitiesRunning[1].expanded, true, "current running turn expands");
  assert.equal(activitiesRunning[1].active, true);
  assert.equal(running.at(-1).kind, "assistant");
  assert.equal(running.at(-1).content, "最终答复");

  for (const row of activitiesRunning) {
    const html = renderActivity(row, renderOpts);
    if (row.expanded) {
      assert.match(html, /data-fold="activity" data-live open/);
      assert.match(html, />执行中/);
    } else {
      assert.match(html, /data-fold="activity"\s*>/);
      assert.doesNotMatch(html, /data-fold="activity"[^>]*open/);
    }
  }

  const completed = conversationRows(items, false);
  for (const row of completed.filter((r) => r.kind === "activity")) {
    assert.equal(row.expanded, false, "finished turns fold their progress");
    assert.equal(row.active, false);
    const html = renderActivity(row, renderOpts);
    assert.doesNotMatch(html, /data-fold="activity"[^>]*open/);
  }
});

test("independent AGY replies keep their thinking and are never swallowed or concatenated", () => {
  const items = [
    { kind: "user", idx: 0, step_index: 0, content: "开始" },
    {
      kind: "assistant", idx: 1, step_index: 1, content: "第一段独立结论", thinking: "第一段思考",
      tool_calls: [], tool_results: [], model: "gemini-4-neon-high",
    },
    {
      kind: "assistant", idx: 2, step_index: 2, content: "第二段独立结论", thinking: "第二段思考",
      tool_calls: [], tool_results: [],
    },
  ];
  const rows = conversationRows(items, false);
  assert.deepEqual(rows.map((r) => r.kind), ["user", "activity", "assistant", "activity", "assistant"]);

  const firstActivity = rows[1];
  assert.equal(firstActivity.events.length, 1);
  assert.deepEqual(firstActivity.events[0], { type: "thought", text: "第一段思考" });
  assert.equal(rows[2].content, "第一段独立结论");
  assert.equal(rows[2].thinking, "");
  assert.equal(rows[2].model, "gemini-4-neon-high");
  assert.equal(rows[4].content, "第二段独立结论");
  assert.equal(rows[4].content.includes("第一段"), false);
});

test("tool calls and results pair by pair_id and order by step_index", () => {
  const items = [
    { kind: "user", idx: 0, step_index: 0, content: "go" },
    {
      kind: "assistant", idx: 1, step_index: 10, content: "", thinking: "",
      tool_calls: [
        { name: "call_one", args: "a", step_index: 1, pair_id: "p1", args_ref: "tc:0:1:args:0" },
        { name: "call_three", args: "c", step_index: 3, pair_id: "p3" },
        { name: "call_five", args: "e", step_index: 5, pair_id: "p5" },
      ],
      tool_results: [
        { step_index: 4, pair_id: "p3", content: "res_three", error: "" },
        { step_index: 2, pair_id: "p1", content: "", error: "boom", error_ref: "tc:1:2:error" },
        { step_index: 6, pair_id: "p5", content: "res_five", error: "" },
        { step_index: 7, content: "unpaired_result", error: "" },
      ],
    },
  ];
  const [activity] = conversationRows(items, false).filter((r) => r.kind === "activity");
  assert.equal(activity.calls, 3);
  assert.equal(activity.failures, 1);

  const tools = activity.events.filter((e) => e.type === "tool");
  assert.deepEqual(tools.map((e) => e.call?.name || "执行记录"), ["call_one", "call_three", "call_five", "执行记录"]);
  assert.deepEqual(tools.map((e) => e.result?.content || e.result?.error), ["boom", "res_three", "res_five", "unpaired_result"]);
  assert.equal(tools[0].result?.error, "boom");
  assert.equal(tools[0].failed, true);
  assert.equal(tools[1].failed, false);

  const html = renderActivity(activity, renderOpts);
  assert.match(html, /data-fold="step-0"[^>]*>\s*<summary><span class="step-status">错误/);
  assert.match(html, /class="tool-step failed" data-fold="step-0">/);
  assert.doesNotMatch(html, /class="tool-step failed"[^>]*\bopen\b/);
  assert.match(html, /class="work-run" data-fold="run-0"><summary>[^<]*<span class="tool-err-badge">1 个错误<\/span>/);
  assert.doesNotMatch(html, /class="work-run"[^>]*\bopen\b/);
  assert.match(html, /<span class="tool-err-badge">1 个错误<\/span>/);
});

test("todo progress folds into activity, shows latest icons, and exposes failures", () => {
  const items = [
    { kind: "user", idx: 0, step_index: 0, content: "go" },
    {
      kind: "system", idx: 1, step_index: 1, event_type: "todo", content: "待办：\n...",
      todos: [
        { text: "已完成项", status: "completed" },
        { text: "进行中项", status: "in_progress" },
        { text: "待办项", status: "pending" },
        { text: "失败项", status: "failed" },
      ],
    },
    {
      kind: "assistant", idx: 2, step_index: 1, content: "", thinking: "",
      tool_calls: [{ name: "update_steps", args: "{}", step_index: 1 }], tool_results: [],
    },
  ];
  const rows = conversationRows(items, false);
  assert.deepEqual(rows.map((r) => r.kind), ["user", "activity"]);
  const activity = rows[1];
  assert.equal(activity.todos.length, 4);

  const html = renderActivity(activity, renderOpts);
  assert.match(html, /任务进度 1\/4/);
  assert.match(html, /1 失败/);
  assert.match(html, /1 个错误/);
  assert.match(html, /<svg class="task-status done" role="img" aria-label="完成"/);
  assert.match(html, /<svg class="task-status active" role="img" aria-label="进行中"/);
  assert.match(html, /<svg class="task-status" role="img" aria-label="待办"/);
  assert.match(html, /<svg class="task-status failed" role="img" aria-label="失败"[\s\S]*?<path d="m7\.25 7\.25 5\.5 5\.5M12\.75 7\.25l-5\.5 5\.5"/);
});

test("activity render exposes fullscreen, on-demand full text with truncation hints and notices", () => {
  const items = [
    { kind: "user", idx: 0, step_index: 0, content: "go" },
    {
      kind: "system", idx: 1, step_index: 1, event_type: "notification", level: "error",
      content: "后台任务异常",
    },
    {
      kind: "assistant", idx: 2, step_index: 2, content: "正在处理", thinking: "思考",
      tool_calls: [{
        name: "read_file", args: "preview\n… (已截断，原长 900 字符)", step_index: 2,
        pair_id: "p1", args_ref: "tc:10:2:args:0",
      }],
      tool_results: [{ step_index: 3, pair_id: "p1", content: "short output", error: "", content_ref: "tc:11:3:content" }],
    },
  ];
  const [activity] = conversationRows(items, false).filter((r) => r.kind === "activity");
  const html = renderActivity(activity, renderOpts);
  assert.match(html, /data-reader="process">全屏/);
  assert.match(html, /data-tool-ref="tc:10:2:args:0">查看完整内容/);
  assert.match(html, /参数 · 已截断/);
  assert.match(html, /data-copy-label="复制预览">复制预览/);
  assert.match(html, /data-tool-ref="tc:11:3:content">查看完整内容/);
  assert.match(html, /class="progress-note"/);
  assert.match(html, /复制中间进展/);
  assert.match(html, /<div class="process-notice failed">后台任务异常<\/div>/);
  assert.match(renderNotice({ level: "", content: "提示" }, escapeHtml), /class="process-notice"/);
});

test("async notifications stay visible outside or inside the process timeline", () => {
  const standalone = {
    kind: "system", idx: 1, step_index: 1, content: "[Message] timestamp=2026-12-25 content=后台任务完成",
  };
  assert.deepEqual(conversationRows([standalone], false), [standalone]);

  const items = [
    { kind: "user", idx: 0, step_index: 0, content: "go" },
    { kind: "system", idx: 1, step_index: 1, event_type: "notification", content: "异步通知内容" },
    {
      kind: "assistant", idx: 2, step_index: 2, content: "", thinking: "t",
      tool_calls: [{ name: "run_command", args: "ls", step_index: 3 }], tool_results: [],
    },
    { kind: "assistant", idx: 3, step_index: 4, content: "完成", thinking: "", tool_calls: [], tool_results: [] },
  ];
  const rows = conversationRows(items, false);
  assert.deepEqual(rows.map((r) => r.kind), ["user", "activity", "assistant"]);
  const activity = rows[1];
  const notice = activity.events.find((e) => e.type === "notice");
  assert.equal(notice.item.content, "异步通知内容");
  assert.match(renderActivity(activity, renderOpts), /异步通知内容/);
  assert.equal(rows.at(-1).content, "完成");
});

test("renderActivity caches unchanged blocks and respects clearActivityRenderCache", () => {
  clearActivityRenderCache();
  let mdCalls = 0;
  let copyCalls = 0;
  const countingOpts = {
    escapeHtml,
    renderMarkdown: (md) => {
      mdCalls += 1;
      return `<p>${escapeHtml(md)}</p>`;
    },
    renderCopyButton: (text, opts = {}) => {
      copyCalls += 1;
      return renderCopyButton(text, opts);
    },
  };
  const items = [
    { kind: "user", idx: 0, step_index: 0, content: "go" },
    {
      kind: "assistant", idx: 1, step_index: 1, content: "阶段进展", thinking: "思考一",
      tool_calls: [{ name: "read_file", args: "/a.txt", step_index: 2, pair_id: "p1" }],
      tool_results: [{ step_index: 3, pair_id: "p1", content: "ok-a", error: "" }],
    },
  ];
  const [activity1] = conversationRows(items, true).filter((r) => r.kind === "activity");
  const html1 = renderActivity(activity1, countingOpts);
  assert.equal(mdCalls, 1);
  assert.equal(copyCalls, 1);

  // Append a new tool call: progress note stays cached, no extra markdown/copy work
  const items2 = [
    ...items,
    {
      kind: "assistant", idx: 2, step_index: 4, content: "", thinking: "",
      tool_calls: [{ name: "run_command", args: "pwd", step_index: 5 }],
      tool_results: [],
    },
  ];
  const [activity2] = conversationRows(items2, true).filter((r) => r.kind === "activity");
  const html2 = renderActivity(activity2, countingOpts);
  assert.equal(mdCalls, 1);
  assert.equal(copyCalls, 1);
  assert.match(html2, /pwd/);

  // Clearing cache forces fresh render
  clearActivityRenderCache();
  const html1Again = renderActivity(activity1, countingOpts);
  assert.equal(html1Again, html1);
  assert.equal(mdCalls, 2);
  assert.equal(copyCalls, 2);
});

