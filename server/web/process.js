// Timeline rows for AGY conversations. Transport rows stay intact: pagination
// and streaming replace them by sequence/index, so grouping is derived here.
function toolSteps(item) {
  const calls = item.tool_calls || [];
  const results = item.tool_results || [];
  const pairs = new Map();
  const steps = calls.map(call => {
    const step = { call };
    if (call.pair_id) pairs.set(call.pair_id, step);
    return step;
  });
  for (const result of results) {
    const step = pairs.get(result.pair_id);
    if (step && !step.result) step.result = result;
    else steps.push({ result });
  }
  const index = step => step.call?.step_index ?? step.result?.step_index;
  if (steps.length > 1 && steps.every(step => index(step) != null)) {
    steps.sort((a, b) => index(a) - index(b));
  }
  return steps;
}

function hasWork(item) {
  return item.thinking?.trim() || item.tool_calls?.length || item.tool_results?.length;
}

function plainText(item) {
  return item.kind === 'assistant' && item.content?.trim() && !hasWork(item);
}

function withoutWork(item) {
  return { ...item, thinking: '', tool_calls: [], tool_results: [] };
}

export function conversationRows(items, running) {
  const rows = [];
  const turn = [];
  function flush() {
    if (!turn.length) return;
    let end = turn.length;
    // A resumed answer can break in the middle of a word.
    while (end && turn[end - 1].kind === 'system') end--;
    let start = end;
    while (start && plainText(turn[start - 1])) {
      start--;
      // A Todo refresh doesn't split a resumed answer into two messages.
      while (start && turn[start - 1].event_type === 'todo') start--;
    }
    while (start < end && turn[start].kind === 'system') start++;
    const first = turn[0];
    const events = [];
    let todos;
    let failures = 0;
    let calls = 0;
    let progress = 0;
    for (let i = 0; i < start; i++) {
      const item = turn[i];
      if (item.kind === 'system') {
        if (item.event_type === 'todo') todos = item.todos;
        else events.push({ type: 'notice', item });
        continue;
      }
      if (item.thinking?.trim()) events.push({ type: 'thought', text: item.thinking });
      if (item.content?.trim()) {
        events.push({ type: 'progress', text: item.content });
        progress++;
      }
      for (const step of toolSteps(item)) {
        const failed = Boolean(step.result?.error) || ['failed', 'canceled'].includes(step.call?.status);
        if (failed) failures++;
        if (step.call) calls++;
        events.push({ type: 'tool', ...step, failed });
      }
    }
    // Status updates can arrive after the final answer. Keep their position
    // without demoting that answer to an intermediate message.
    const notices = [];
    for (let i = start; i < turn.length; i++) {
      const item = turn[i];
      if (item.event_type === 'todo') todos = item.todos;
      else if (item.kind === 'system') notices.push(item);
    }
    if (events.length || todos?.length) {
      rows.push({
        kind: 'activity', idx: first.idx, step_index: first.step_index,
        seq_start: first.seq_start, seq_end: turn[Math.max(0, start - 1)].seq_end,
        events, todos, calls, progress, failures, active: false, expanded: false,
      });
    }
    if (start < end) {
      const reply = withoutWork(turn[start]);
      for (let i = start + 1; i < end; i++) {
        if (turn[i].kind === 'assistant') reply.content += turn[i].content;
      }
      reply.seq_end = turn[end - 1].seq_end;
      rows.push(reply);
    }
    rows.push(...notices);
    turn.length = 0;
  }
  for (const item of items) {
    if (item.kind === 'system') {
      if (['todo', 'notification', 'compaction'].includes(item.event_type)) turn.push(item);
      else {
        flush();
        rows.push(item);
      }
      continue;
    }
    if (item.kind !== 'assistant') {
      flush();
      rows.push(item);
      continue;
    }
    // AGY keeps the final answer and its reasoning on the same planner row.
    // Keep standalone responses (including their metadata) as independent cards.
    const agyAnswer = item.content?.trim() && !item.tool_calls?.length && !item.tool_results?.length;
    if (item.ask_questions?.length || agyAnswer) {
      if (hasWork(item)) turn.push({ ...item, content: '' });
      flush();
      rows.push(hasWork(item) ? withoutWork(item) : item);
      continue;
    }
    if (!hasWork(item)) {
      if (!item.content?.trim()) continue;
    }
    turn.push(item);
  }
  flush();
  // AGY may split one turn across several planner and system rows.
  if (running) {
    let latest = true;
    for (let i = rows.length - 1; i >= 0 && rows[i].kind !== 'user'; i--) {
      if (rows[i].kind !== 'activity') continue;
      rows[i].expanded = true;
      rows[i].active = latest;
      latest = false;
    }
  }
  return rows;
}

function taskStatusIcon(status) {
  const done = status === 'completed';
  const active = status === 'in_progress';
  const failed = status === 'failed';
  const label = done ? '完成' : active ? '进行中' : failed ? '失败' : '待办';
  const shape = failed
    ? '<circle cx="10" cy="10" r="8.25"/><path d="m7.25 7.25 5.5 5.5M12.75 7.25l-5.5 5.5"/>'
    : done
    ? '<circle cx="10" cy="10" r="9" fill="currentColor" stroke="none"/><path d="m5.5 10 3 3 6-6" stroke="var(--surface-subtle)" stroke-width="2"/>'
    : '<circle cx="10" cy="10" r="8.25"/>' + (active ? '<path d="M10 5v5l3 2"/>' : '');
  return `<svg class="task-status${done ? ' done' : active ? ' active' : failed ? ' failed' : ''}" role="img" aria-label="${label}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`;
}

const ACTIVITY_BLOCK_CACHE_LIMIT = 512;
const _activityBlockCache = new Map();

export function clearActivityRenderCache() {
  _activityBlockCache.clear();
}

function _cacheGetBlock(key) {
  return _activityBlockCache.get(key);
}

function _cacheSetBlock(key, html) {
  if (_activityBlockCache.size >= ACTIVITY_BLOCK_CACHE_LIMIT && !_activityBlockCache.has(key)) {
    const oldest = _activityBlockCache.keys().next().value;
    if (oldest !== undefined) _activityBlockCache.delete(oldest);
  }
  _activityBlockCache.set(key, html);
  return html;
}

function _eventCachePart(event, id) {
  if (event.type === 'thought') {
    const t = String(event.text ?? '');
    return `T:${id}:${t.length}:${t}`;
  }
  if (event.type === 'progress') {
    const t = String(event.text ?? '');
    return `P:${id}:${t.length}:${t}`;
  }
  if (event.type === 'notice') {
    const it = event.item || {};
    return `N:${id}:${it.level || ''}:${it.content || ''}`;
  }
  const c = event.call || {};
  const r = event.result || {};
  return `S:${id}:${event.failed ? 1 : 0}:${c.status || ''}:${c.name || ''}:${c.args || ''}:${c.args_ref || ''}:${r.error || ''}:${r.error_ref || ''}:${r.content || ''}:${r.content_ref || ''}`;
}

export function renderActivity(row, { escapeHtml: esc, renderMarkdown, renderCopyButton }) {
  const parts = [];
  if (row.progress) parts.push(`${row.progress} 条进展`);
  if (row.calls) parts.push(`${row.calls} 次调用`);
  const thoughts = row.events.filter(e => e.type === 'thought').length;
  if (thoughts) parts.push(`${thoughts} 段思考`);
  const tasks = row.todos || [];
  const done = tasks.filter(t => t.status === 'completed').length;
  const failedTasks = tasks.filter(t => t.status === 'failed').length;
  const errors = (row.failures || 0) + failedTasks;
  const taskList = tasks.length ? `<details class="task-progress" data-fold="tasks" open>
    <summary>任务进度 ${done}/${tasks.length}${failedTasks ? ` <span class="tool-err-badge">· ${failedTasks} 失败</span>` : ''}<progress max="${tasks.length}" value="${done}"></progress></summary>
    <ul>${tasks.map(t => `<li>${taskStatusIcon(t.status)}${esc(t.text)}</li>`).join('')}</ul></details>` : '';

  function field(title, text, ref) {
    if (!text && !ref) return '';
    const clipped = Boolean(ref) || /\[truncated\]$|… \(已截断，原长 \d+ 字符\)$|<truncated /.test(text);
    const more = ref ? `<button type="button" class="link-btn" data-tool-ref="${esc(ref)}">查看完整内容</button>` : '';
    return `<div class="tool-block"><div class="tool-block-title"><span>${title}${clipped ? ' · 已截断' : ''}</span>${more}
      <button type="button" class="copy-btn" data-copy-label="${clipped ? '复制预览' : '复制'}">${clipped ? '复制预览' : '复制'}</button></div><pre>${esc(text || '')}</pre></div>`;
  }
  function stepHtml(event, id) {
    if (event.type === 'thought') {
      return `<details data-fold="thought-${id}"><summary>思考过程</summary>${field('思考', event.text)}</details>`;
    }
    const { call, result, failed } = event;
    const pending = ['running', 'pending', 'in_progress'].includes(call?.status);
    const status = failed ? '错误' : pending ? '执行中' : result ? '完成' : '调用';
    const name = call?.name || '执行记录';
    const hint = (call?.args || '').split('\n', 1)[0].slice(0, 85);
    return `<details class="tool-step${failed ? ' failed' : ''}" data-fold="step-${id}">
      <summary><span class="step-status">${status}</span><strong>${esc(name)}</strong><span class="step-hint">${esc(hint)}</span></summary>
      ${field('参数', call?.args, call?.args_ref)}${field('错误', result?.error, result?.error_ref)}${field('输出', result?.content, result?.content_ref)}
    </details>`;
  }
  const cacheScope = `${row.idx ?? ''}:${row.step_index ?? ''}`;
  const blocks = [];
  for (let i = 0; i < row.events.length;) {
    const event = row.events[i];
    if (event.type === 'progress') {
      const ckey = `${cacheScope}|${_eventCachePart(event, i)}`;
      let html = _cacheGetBlock(ckey);
      if (html === undefined) {
        html = _cacheSetBlock(
          ckey,
          `<section class="progress-note"><div class="progress-meta">中间进展${renderCopyButton(event.text, { ariaLabel: '复制中间进展' })}</div><div class="markdown-body">${renderMarkdown(event.text)}</div></section>`,
        );
      }
      blocks.push(html);
      i++;
    } else if (event.type === 'notice') {
      const ckey = `${cacheScope}|${_eventCachePart(event, i)}`;
      let html = _cacheGetBlock(ckey);
      if (html === undefined) {
        html = _cacheSetBlock(ckey, renderNotice(event.item, esc));
      }
      blocks.push(html);
      i++;
    } else {
      const first = i;
      const runEvents = [];
      const keyParts = [cacheScope, `R:${first}`];
      while (i < row.events.length && ['tool', 'thought'].includes(row.events[i].type)) {
        const step = row.events[i];
        runEvents.push([step, i]);
        keyParts.push(_eventCachePart(step, i));
        i++;
      }
      const ckey = keyParts.join('|');
      let html = _cacheGetBlock(ckey);
      if (html === undefined) {
        let tools = 0;
        let errorSteps = 0;
        const steps = [];
        for (const [step, stepId] of runEvents) {
          if (step.type === 'tool') tools++;
          if (step.failed) errorSteps++;
          const stepKey = `${cacheScope}|${_eventCachePart(step, stepId)}`;
          let sHtml = _cacheGetBlock(stepKey);
          if (sHtml === undefined) {
            sHtml = _cacheSetBlock(stepKey, stepHtml(step, stepId));
          }
          steps.push(sHtml);
        }
        const count = i - first - tools;
        const label = [tools && `${tools} 条执行记录`, count && `${count} 段思考`].filter(Boolean).join(' · ');
        html = _cacheSetBlock(
          ckey,
          `<details class="work-run" data-fold="run-${first}"><summary>${label}${errorSteps ? `<span class="tool-err-badge">${errorSteps} 个错误</span>` : ''}</summary>${steps.join('')}</details>`,
        );
      }
      blocks.push(html);
    }
  }
  return `<div class="activity-head"><button type="button" class="link-btn" data-reader="process">全屏</button></div>
    <details class="activity" data-fold="activity" ${row.expanded ? 'data-live open' : ''}>
      <summary><span>${row.active ? '执行中' : '过程'}${errors ? `<span class="tool-err-badge"> · ${errors} 个错误</span>` : ''}<small>${parts.join(' · ')}</small></span></summary>
      <div class="activity-body">${taskList}${blocks.join('')}</div>
    </details>`;
}

export function renderNotice(item, esc) {
  return `<div class="process-notice${item.level === 'error' ? ' failed' : ''}">${esc(item.content || '')}</div>`;
}
