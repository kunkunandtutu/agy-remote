// AGY Remote PWA Frontend — zero external dependencies, XSS-safe Markdown
import { clearActivityRenderCache, conversationRows, renderActivity, renderNotice } from "./process.js?v=1.4.0";

const state = {
  authenticated: false,
  authRequired: false,
  canStop: true,
  canCheckQuota: true,
  quotaSnapshot: null,
  quotaLoading: false,
  projects: [],
  allConversations: [],
  conversations: [],
  listLoaded: false,
  listReqSeq: 0,
  totalRunning: 0,
  totalUnread: 0,
  filterProject: "",
  filterStatus: "",
  searchQuery: "",
  includeArchived: false,
  activeConvId: "",
  lastDetailConvId: "",
  activeDetail: null,
  usageData: null,
  usageCid: null,
  usageLoading: false,
  usageError: null,
  usageSubagentsExpanded: false,
  detailReqSeq: 0,
  detailLoading: false,
  detailRefreshing: false,
  detailRefreshPending: false,
  detailAbortCtrl: null,
  listAbortCtrl: null,
  pendingOpenScrollMode: null,
  sse: null,
  searchTimer: null,
  handoffPollTimer: null,
  handoffAutoJumpJobId: "",
  loadingMore: false,
  autoStickBottom: true,
  msgAttachments: [],
  newAttachments: [],
  lastResumeSyncAt: 0,
  subagentPanelOpen: false,
  subagentComposerUnlocked: {},
  askSelections: {},
  pendingShare: null,
};

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ATTACH_HEADER_MARKERS = [
  "[附件列表（已保存至桌面端本机，可直接用 read_file 查看图片/文档）]",
  "[附件列表（已保存至 Mac 本机，可直接用 read_file 查看图片/文档）]",
];

const MODEL_CATALOG = {
  default: {
    label: "跟随桌面端默认",
    defaultEffort: "",
    efforts: [{ value: "", label: "自动" }],
  },
  "gemini-4-neon": {
    label: "Gemini 4 Neon",
    defaultEffort: "xhigh",
    efforts: [
      { value: "xhigh", label: "Extra (xh)" },
      { value: "high", label: "High" },
      { value: "medium", label: "Medium" },
      { value: "low", label: "Low" },
    ],
  },
  "gemini-4-carbon": {
    label: "Gemini 4 Carbon",
    defaultEffort: "high",
    efforts: [
      { value: "high", label: "High" },
      { value: "medium", label: "Medium" },
      { value: "low", label: "Low" },
    ],
  },
};

const $ = (id) => document.getElementById(id);

function formatTokens(n) {
  const num = Number(n || 0);
  if (num >= 1000000) return `${(num / 1000000).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (num >= 100000) return `${Math.round(num / 1000)}k`;
  if (num >= 1000) return `${(num / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(num));
}

function formatPercent(ratio, digits = 0) {
  if (ratio === null || ratio === undefined || Number.isNaN(Number(ratio))) return "—";
  return `${(Number(ratio) * 100).toFixed(digits)}%`;
}

function formatFileSize(bytes) {
  const n = Math.max(0, Number(bytes || 0));
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

// ---------------------------------------------------------------------------
// Theme & Toast Helpers
// ---------------------------------------------------------------------------

function syncNativeTheme() {
  if (!window.AndroidBridge || typeof window.AndroidBridge.setTheme !== "function") return;
  const cur = document.documentElement.getAttribute("data-theme");
  const isDark = cur
    ? cur === "dark"
    : window.matchMedia("(prefers-color-scheme: dark)").matches;
  try {
    window.AndroidBridge.setTheme(Boolean(isDark));
  } catch {
    // Ignore bridge errors
  }
}

const COPY_STORE_LIMIT = 3000;
const copyTextStore = new Map();
const copyIdByText = new Map();
let copyTextSeq = 0;

function clearCopyTextStore() {
  copyTextStore.clear();
  copyIdByText.clear();
}

const COPY_ICON_SVG =
  `<svg class="copy-btn-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
  `<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"></rect>` +
  `<path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"></path>` +
  `</svg>`;

const CHECK_ICON_SVG =
  `<svg class="copy-btn-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
  `<path d="M3.2 8.4l3.1 3.1 6.5-6.8"></path>` +
  `</svg>`;

function registerCopyText(text) {
  const val = String(text ?? "");
  const existing = copyIdByText.get(val);
  if (existing && copyTextStore.has(existing)) {
    return existing;
  }
  const id = `cp_${++copyTextSeq}`;
  copyTextStore.set(id, val);
  copyIdByText.set(val, id);
  if (copyTextStore.size > COPY_STORE_LIMIT) {
    const oldest = copyTextStore.keys().next().value;
    if (oldest !== undefined) {
      const oldVal = copyTextStore.get(oldest);
      copyTextStore.delete(oldest);
      if (oldVal !== undefined && copyIdByText.get(oldVal) === oldest) {
        copyIdByText.delete(oldVal);
      }
    }
  }
  return id;
}

function renderCopyButton(text, opts = {}) {
  const label = opts.label || "复制";
  const doneLabel = opts.doneLabel || "已复制";
  const ariaLabel = opts.ariaLabel || label;
  const variant = opts.variant || "";
  const extraClass =
    variant === "dark"
      ? " copy-btn-dark copy-code-btn"
      : variant === "ghost"
      ? " copy-btn-ghost"
      : "";
  const id = registerCopyText(text);
  return (
    `<button type="button" class="copy-btn${extraClass}" data-copy-id="${id}" ` +
    `data-copy-label="${escapeHtml(label)}" data-copy-done="${escapeHtml(doneLabel)}" ` +
    `aria-label="${escapeHtml(ariaLabel)}">` +
    `${COPY_ICON_SVG}<span class="copy-btn-label">${escapeHtml(label)}</span></button>`
  );
}

function resolveCopyText(btn) {
  const id = btn?.dataset?.copyId;
  if (id && copyTextStore.has(id)) {
    return copyTextStore.get(id);
  }
  if (btn?.dataset?.copy) {
    try {
      return decodeURIComponent(btn.dataset.copy);
    } catch {
      return btn.dataset.copy;
    }
  }
  const codeBlock = btn?.closest(".code-block");
  if (codeBlock) return codeBlock.querySelector("pre code")?.textContent || "";
  const toolBlock = btn?.closest(".tool-block");
  if (toolBlock) return toolBlock.querySelector("pre")?.textContent || "";
  const quoteBlock = btn?.closest(".md-quote-block");
  if (quoteBlock) return quoteBlock.querySelector(".md-quote-body")?.innerText || "";
  const tableBlock = btn?.closest(".md-table-block");
  if (tableBlock) return tableBlock.querySelector("table")?.innerText || "";
  const msgRow = btn?.closest(".msg-row");
  if (msgRow) return msgRow.querySelector(".markdown-body")?.innerText || "";
  return "";
}

function setCopyButtonFeedback(btn, ok) {
  if (!ok) {
    showToast("复制失败，请手动长按选择复制", 2600);
    return;
  }
  const origLabel = btn.dataset.copyLabel || "复制";
  const doneLabel = btn.dataset.copyDone || "已复制";
  btn.classList.add("copied");
  btn.innerHTML = `${CHECK_ICON_SVG}<span class="copy-btn-label">${escapeHtml(doneLabel)}</span>`;
  if (btn._copyTimer) clearTimeout(btn._copyTimer);
  btn._copyTimer = setTimeout(() => {
    btn.classList.remove("copied");
    btn.innerHTML = `${COPY_ICON_SVG}<span class="copy-btn-label">${escapeHtml(origLabel)}</span>`;
    btn._copyTimer = null;
  }, 1500);
}

function execCommandCopy(str) {
  let ta = null;
  try {
    ta = document.createElement("textarea");
    ta.value = str;
    ta.setAttribute("readonly", "");
    ta.setAttribute("aria-hidden", "true");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    ta.style.fontSize = "16px";
    const readers = document.querySelectorAll("dialog.board-reader[open]");
    (readers[readers.length - 1] || document.body).appendChild(ta);
    const sel = window.getSelection ? window.getSelection() : null;
    const prevRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, str.length);
    const ok = Boolean(document.execCommand && document.execCommand("copy"));
    if (sel) {
      sel.removeAllRanges();
      if (prevRange) sel.addRange(prevRange);
    }
    return ok;
  } catch {
    return false;
  } finally {
    ta?.remove();
  }
}

async function copyToClipboard(text) {
  const str = String(text ?? "");
  if (window.AndroidBridge && typeof window.AndroidBridge.copyText === "function") {
    try {
      window.AndroidBridge.copyText(str);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(str);
      return true;
    } catch {
      // Fallback below
    }
  }
  return execCommandCopy(str);
}

function initTheme() {
  const saved = localStorage.getItem("agy_board_theme");
  if (saved === "dark" || saved === "light") {
    document.documentElement.setAttribute("data-theme", saved);
  }
  syncNativeTheme();
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", syncNativeTheme);
}

function getEffectiveTheme() {
  const cur = document.documentElement.getAttribute("data-theme");
  if (cur === "dark" || cur === "light") return cur;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function syncListMenuIndicator() {
  const searchOpen = !$("search-row")?.classList.contains("hidden");
  $("list-menu-btn")?.classList.toggle("active", searchOpen || Boolean(state.searchQuery));
}

function updateListMenuLabels() {
  const searchOpen = !$("search-row")?.classList.contains("hidden");
  const searchBtn = $("list-act-search");
  if (searchBtn) {
    searchBtn.textContent = searchOpen || state.searchQuery ? "关闭并清除搜索" : "搜索会话";
  }
  const themeBtn = $("list-act-theme");
  if (themeBtn) {
    const isDark = getEffectiveTheme() === "dark";
    themeBtn.textContent = isDark ? "切换为浅色主题（当前：深色）" : "切换为深色主题（当前：浅色）";
  }
}

function openListMenuModal() {
  updateListMenuLabels();
  $("list-menu-modal")?.classList.remove("hidden");
}

function toggleTheme() {
  const next = getEffectiveTheme() === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("agy_board_theme", next);
  syncNativeTheme();
  updateListMenuLabels();
}

let toastTimer = null;
function showToast(msg, ms = 2600) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatCompactTime(iso) {
  if (!iso) return "";
  const d = new Date(String(iso).replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diffSec < 60) return "<1m";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d`;
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${m}-${day}`;
}

function parseIsoMs(iso) {
  if (!iso) return 0;
  const ms = Date.parse(String(iso).replace(" ", "T"));
  return Number.isNaN(ms) ? 0 : ms;
}

function refreshRelativeTimesInDOM() {
  if (state.activeConvId) return;
  document.querySelectorAll(".conv-card-time[data-ts]").forEach((el) => {
    const ts = el.dataset.ts;
    if (ts) el.textContent = formatCompactTime(ts);
  });
}

function formatClock(iso) {
  if (!iso) return "";
  const d = new Date(iso.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// ---------------------------------------------------------------------------
// Safe Lightweight Markdown Renderer
// ---------------------------------------------------------------------------

function renderInline(raw) {
  let text = escapeHtml(raw);
  // Inline code placeholders so bold/italic won't break inside code
  const codeSlots = [];
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const plainLen = code.replace(/&amp;|&lt;|&gt;|&quot;|&#39;/g, "_").length;
    const cls = plainLen <= 24 && !/\s{2,}/.test(code) ? ' class="code-nowrap"' : "";
    const idx = codeSlots.push(`<code${cls} data-inline-copy="1">${code}</code>`) - 1;
    return `\u0000CODE${idx}\u0000`;
  });
  // Markdown links [label](url) with safe protocol whitelist
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const unescapedUrl = url.replace(/&amp;/g, "&");
    if (/^(https?:|mailto:)/i.test(unescapedUrl)) {
      return `<a href="${escapeHtml(unescapedUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    }
    return `<code class="code-nowrap" data-inline-copy="1">${label}</code>`;
  });
  text = text.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, "$1<em>$2</em>");
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSlots[Number(idx)] || "");
  return text;
}

function isTableSeparatorLine(line) {
  if (!line || !line.includes("-")) return false;
  return /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+(?:\s*:?-{2,}:?\s*)\|?\s*$/.test(line);
}

function isTableStart(lines, idx) {
  return (
    idx + 1 < lines.length &&
    lines[idx].includes("|") &&
    isTableSeparatorLine(lines[idx + 1])
  );
}

function splitTableRow(row) {
  let s = String(row || "").trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < s.length && s[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(sepLine, colCount) {
  const parts = splitTableRow(sepLine);
  const aligns = [];
  for (let i = 0; i < colCount; i++) {
    const p = (parts[i] || "").trim();
    if (p.startsWith(":") && p.endsWith(":")) aligns.push("center");
    else if (p.endsWith(":")) aligns.push("right");
    else aligns.push("left");
  }
  return aligns;
}

function parseFenceOpen(line) {
  const m = String(line || "").match(/^(\s*)(`{3,}|~{3,})([^\r\n]*)$/);
  if (!m) return null;
  const marker = m[2];
  const info = m[3].trim();
  if (marker[0] === "`" && info.includes("`")) return null;
  const langToken = info ? info.split(/\s+/)[0] : "";
  return {
    indent: m[1] || "",
    char: marker[0],
    len: marker.length,
    lang: langToken || "text",
  };
}

function isFenceClose(line, fence) {
  const m = String(line || "").match(/^\s*(`{3,}|~{3,})\s*$/);
  return Boolean(m && m[1][0] === fence.char && m[1].length >= fence.len);
}

function renderMarkdown(md, depth = 0) {
  if (!md) return "";
  const lines = String(md).replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block (supports 3+ backticks/tildes, optional indentation & info string)
    const fence = parseFenceOpen(line);
    if (fence) {
      const codeLines = [];
      i++;
      while (i < lines.length && !isFenceClose(lines[i], fence)) {
        const rawL = lines[i];
        codeLines.push(
          fence.indent && rawL.startsWith(fence.indent) ? rawL.slice(fence.indent.length) : rawL
        );
        i++;
      }
      if (i < lines.length) i++;
      const rawCode = codeLines.join("\n");
      out.push(
        `<div class="code-block">` +
          `<div class="code-block-head"><span class="code-block-lang">${escapeHtml(fence.lang)}</span>` +
          `${renderCopyButton(rawCode, {
            label: "复制",
            variant: "dark",
            ariaLabel: `复制 ${fence.lang} 代码`,
          })}</div>` +
          `<pre><code>${escapeHtml(rawCode)}</code></pre></div>`
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fallback standalone truncation marker
    const truncMatch = line.trim().match(/^<truncated\s+(\d+)\s+bytes>$/i);
    if (truncMatch) {
      out.push(`<div class="md-truncated">… 内容过长已省略 ${escapeHtml(truncMatch[1])} 字节 …</div>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push("<hr />");
      i++;
      continue;
    }

    // Heading (# through ######)
    const heading = line.match(/^\s*(#{1,6})\s+(.+)$/);
    if (heading) {
      const lvl = heading[1].length;
      out.push(`<h${lvl}>${renderInline(heading[2])}</h${lvl}>`);
      i++;
      continue;
    }

    // Blockquote (recursively parses inner tables, lists, headings, paragraphs)
    if (/^\s*>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      while (qLines.length && !qLines[0].trim()) qLines.shift();
      while (qLines.length && !qLines[qLines.length - 1].trim()) qLines.pop();
      if (qLines.length) {
        const rawQuote = qLines.join("\n");
        const innerHtml =
          depth < 4
            ? renderMarkdown(rawQuote, depth + 1)
            : `<p>${qLines.map(renderInline).join("<br />")}</p>`;
        if (depth === 0) {
          out.push(
            `<blockquote class="md-quote-block">` +
              `<div class="md-block-head"><span class="md-block-label">引用</span>` +
              `${renderCopyButton(rawQuote, { label: "复制", ariaLabel: "复制引用内容" })}</div>` +
              `<div class="md-quote-body">${innerHtml}</div>` +
              `</blockquote>`
          );
        } else {
          out.push(`<blockquote>${innerHtml}</blockquote>`);
        }
      }
      continue;
    }

    // Table
    if (isTableStart(lines, i)) {
      const rawTableLines = [line, lines[i + 1]];
      const headers = splitTableRow(line);
      const aligns = parseTableAlignments(lines[i + 1], headers.length);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() && !/^\s*>\s?/.test(lines[i])) {
        rawTableLines.push(lines[i]);
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }
      const rawTable = rawTableLines.join("\n");
      const alignAttr = (ci) => (aligns[ci] && aligns[ci] !== "left" ? ` style="text-align:${aligns[ci]}"` : "");
      out.push(
        `<div class="md-table-block">` +
          `<div class="md-block-head"><span class="md-block-label">表格</span>` +
          `<button type="button" class="link-btn" data-reader="table">全屏</button>` +
          `${renderCopyButton(rawTable, { label: "复制", ariaLabel: "复制表格" })}</div>` +
          `<div class="md-table-wrap"><table><thead><tr>${headers
            .map((h, ci) => `<th${alignAttr(ci)}>${renderInline(h)}</th>`)
            .join("")}</tr></thead><tbody>${bodyRows
            .map(
              (r) =>
                `<tr>${headers
                  .map((_, ci) => `<td${alignAttr(ci)}>${renderInline(r[ci] || "")}</td>`)
                  .join("")}</tr>`
            )
            .join("")}</tbody></table></div></div>`
      );
      continue;
    }

    // Unordered list (preserves nested sub-item indentation)
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      const baseIndent = (line.match(/^(\s*)/) || ["", ""])[1].length;
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const ind = (lines[i].match(/^(\s*)/) || ["", ""])[1].length;
        const txt = lines[i].replace(/^\s*[-*+]\s+/, "");
        items.push({ txt, sub: ind >= baseIndent + 2 });
        i++;
      }
      out.push(
        `<ul>${items
          .map((it) => `<li${it.sub ? ' class="li-sub"' : ""}>${renderInline(it.txt)}</li>`)
          .join("")}</ul>`
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      const baseIndent = (line.match(/^(\s*)/) || ["", ""])[1].length;
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const ind = (lines[i].match(/^(\s*)/) || ["", ""])[1].length;
        const txt = lines[i].replace(/^\s*\d+\.\s+/, "");
        items.push({ txt, sub: ind >= baseIndent + 2 });
        i++;
      }
      out.push(
        `<ol>${items
          .map((it) => `<li${it.sub ? ' class="li-sub"' : ""}>${renderInline(it.txt)}</li>`)
          .join("")}</ol>`
      );
      continue;
    }

    // Paragraph (stops cleanly before any block element including tables & hr)
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !parseFenceOpen(lines[i]) &&
      !/^\s*([-*_])\1{2,}\s*$/.test(lines[i]) &&
      !/^\s*(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^<truncated\s+\d+\s+bytes>$/i.test(lines[i].trim()) &&
      !isTableStart(lines, i)
    ) {
      pLines.push(lines[i]);
      i++;
    }
    if (pLines.length) {
      out.push(`<p>${pLines.map(renderInline).join("<br />")}</p>`);
    } else {
      out.push(`<p>${renderInline(lines[i])}</p>`);
      i++;
    }
  }

  return out.join("\n");
}

// ---------------------------------------------------------------------------
// API Client
// ---------------------------------------------------------------------------

async function api(url, opts = {}) {
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith("/api/auth/")) {
    state.authenticated = false;
    state.authRequired = true;
    closeSSE();
    showAuthGate(data.error || "访问口令已失效，请重新验证");
  }
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Views & Routing
// ---------------------------------------------------------------------------

function syncActiveViewSilent() {
  refreshRelativeTimesInDOM();
  if (state.activeConvId) {
    refreshActiveConversation();
  } else {
    loadConversations(true);
  }
}

function closeSSE() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
}

function connectSSE(convId = "") {
  closeSSE();
  if (document.hidden) return;
  const qs = convId ? `?conversation_id=${encodeURIComponent(convId)}` : "";
  const es = new EventSource(`/api/events${qs}`);
  let openedOnce = false;
  es.addEventListener("connected", () => {
    if (openedOnce) {
      syncActiveViewSilent();
    } else {
      openedOnce = true;
    }
  });
  es.addEventListener("list_updated", () => {
    if (!state.activeConvId) {
      loadConversations(true);
    }
  });
  es.addEventListener("conv_updated", (ev) => {
    try {
      const payload = JSON.parse(ev.data || "{}");
      if (payload.id && payload.id === state.activeConvId) {
        refreshActiveConversation();
      }
    } catch {
      if (state.activeConvId) refreshActiveConversation();
    }
  });
  state.sse = es;
}

function handleNetworkChange() {
  if (document.hidden) return;
  state.lastResumeSyncAt = Date.now();
  closeSSE();
  connectSSE(state.activeConvId || "");
  syncActiveViewSilent();
  if (state.netRetryTimer) clearTimeout(state.netRetryTimer);
  state.netRetryTimer = setTimeout(() => {
    state.netRetryTimer = null;
    if (document.hidden) return;
    if (!state.sse || state.sse.readyState !== 1) {
      connectSSE(state.activeConvId || "");
      syncActiveViewSilent();
    }
  }, 3500);
}

function handleAppResume() {
  if (document.hidden || !state.authenticated) return;
  const now = Date.now();
  if (now - state.lastResumeSyncAt < 600) return;
  state.lastResumeSyncAt = now;
  connectSSE(state.activeConvId || "");
  syncActiveViewSilent();
}

function parseRoute() {
  const h = location.hash || "";
  const m = h.match(/^#\/c\/([0-9a-fA-F-]{36})$/);
  return m ? m[1] : "";
}

async function syncRoute() {
  if (!state.authenticated) return;
  document.querySelectorAll("dialog.board-reader").forEach((dialog) => dialog.close());
  const route = parseRoute();
  if (route) {
    await openDetail(route);
  } else {
    openList();
  }
}

function stopHandoffPoll() {
  if (state.handoffPollTimer) {
    clearTimeout(state.handoffPollTimer);
    state.handoffPollTimer = null;
  }
}

function patchLocalConversation(cid, patch) {
  if (!cid || !state.allConversations.length) return;
  const target = state.allConversations.find((c) => c.id === cid);
  if (!target) return;
  Object.assign(target, patch);

  state.allConversations.sort((a, b) => {
    const pa = a.pinned ? 1 : 0;
    const pb = b.pinned ? 1 : 0;
    if (pa !== pb) return pb - pa;
    const ra = a.status === "running" ? 1 : 0;
    const rb = b.status === "running" ? 1 : 0;
    if (ra !== rb) return rb - ra;
    const ua = a.status !== "running" && a.unread ? 1 : 0;
    const ub = b.status !== "running" && b.unread ? 1 : 0;
    if (ua !== ub) return ub - ua;
    const ta = Math.max(parseIsoMs(a.last_reply_time), parseIsoMs(a.last_modified_time));
    const tb = Math.max(parseIsoMs(b.last_reply_time), parseIsoMs(b.last_modified_time));
    return tb - ta;
  });

  let running = 0;
  let unread = 0;
  const projCounts = new Map();
  for (const c of state.allConversations) {
    const entry = projCounts.get(c.project_id) || { running: 0, unread: 0 };
    if (c.status === "running") {
      running += 1;
      entry.running += 1;
    } else if (c.unread) {
      unread += 1;
      entry.unread += 1;
    }
    projCounts.set(c.project_id, entry);
  }
  state.totalRunning = running;
  state.totalUnread = unread;
  for (const p of state.projects) {
    const cnt = projCounts.get(p.id);
    if (cnt) {
      p.running = cnt.running;
      p.unread = cnt.unread;
    }
  }
}

function patchLocalFromMeta(cid, meta) {
  if (!meta) return;
  patchLocalConversation(cid, {
    status: meta.status,
    status_detail: meta.status_detail,
    waiting_input: Boolean(meta.waiting_input),
    pending_question_preview: meta.pending_question_preview || "",
    has_recent_error: Boolean(meta.has_recent_error),
    watched: Boolean(meta.watched),
    unread: Boolean(meta.unread),
    step_count: meta.step_count,
    last_modified_time: meta.last_modified_time,
    last_reply_time: meta.last_reply_time,
  });
}

function openList(prefetchedData = null) {
  stopHandoffPoll();
  state.detailAbortCtrl?.abort();
  state.detailAbortCtrl = null;
  state.detailRefreshing = false;
  state.detailRefreshPending = false;
  state.detailReqSeq += 1;
  state.detailLoading = false;
  state.activeConvId = "";
  state.activeDetail = null;
  state.usageData = null;
  state.usageCid = null;
  state.usageLoading = false;
  state.usageError = null;
  state.usageSubagentsExpanded = false;
  syncNativeActiveConversation("");
  $("detail-view").classList.add("hidden");
  $("list-view").classList.remove("hidden");
  if (prefetchedData && Array.isArray(prefetchedData.conversations)) {
    state.projects = prefetchedData.projects || [];
    state.totalRunning = prefetchedData.total_running || 0;
    state.totalUnread = prefetchedData.total_unread || 0;
    state.allConversations = prefetchedData.conversations;
    state.listLoaded = true;
    applyLocalFiltersAndRender();
    connectSSE("");
    return;
  }
  if (state.listLoaded && !state.searchQuery) {
    applyLocalFiltersAndRender();
  }
  connectSSE("");
  loadConversations(state.listLoaded);
}

// ---------------------------------------------------------------------------
// List View Rendering
// ---------------------------------------------------------------------------

function applyLocalFiltersAndRender() {
  const q = state.searchQuery.trim().toLowerCase();
  state.conversations = state.allConversations.filter((c) => {
    if (state.filterProject && c.project_id !== state.filterProject) return false;
    if (state.filterStatus === "running" && c.status !== "running") return false;
    if (state.filterStatus === "unread" && (c.status === "running" || !c.unread)) return false;
    if (q) {
      const hay = `${c.title || ""} ${c.preview || ""} ${c.project_name || ""} ${c.id || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  renderHeaderStats();
  renderProjectPills();
  renderConversationList();
}

async function loadConversations(silent = false) {
  state.listAbortCtrl?.abort();
  const ctrl = new AbortController();
  state.listAbortCtrl = ctrl;
  const seq = ++state.listReqSeq;
  const params = new URLSearchParams();
  const hasRemoteSearch = Boolean(state.searchQuery);
  if (hasRemoteSearch) {
    if (state.filterProject) params.set("project_id", state.filterProject);
    if (state.filterStatus) params.set("status", state.filterStatus);
    params.set("q", state.searchQuery);
    params.set("limit", "100");
  } else {
    params.set("limit", "200");
  }
  if (state.includeArchived) params.set("include_archived", "1");

  try {
    const data = await api(`/api/conversations?${params.toString()}`, { signal: ctrl.signal });
    if (seq !== state.listReqSeq) return;
    state.projects = data.projects || [];
    state.totalRunning = data.total_running || 0;
    state.totalUnread = data.total_unread || 0;
    if (hasRemoteSearch) {
      state.conversations = data.conversations || [];
      renderHeaderStats();
      renderProjectPills();
      renderConversationList();
    } else {
      state.allConversations = data.conversations || [];
      state.listLoaded = true;
      applyLocalFiltersAndRender();
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
    if (!silent) showToast(err.message);
  } finally {
    if (state.listAbortCtrl === ctrl) {
      state.listAbortCtrl = null;
    }
  }
}

function renderHeaderStats() {
  const runBadge = $("seg-running-badge");
  if (state.totalRunning > 0) {
    runBadge.textContent = String(state.totalRunning);
    runBadge.classList.remove("hidden");
  } else {
    runBadge.classList.add("hidden");
  }

  const unreadBadge = $("seg-unread-badge");
  if (state.totalUnread > 0) {
    unreadBadge.textContent = String(state.totalUnread);
    unreadBadge.classList.remove("hidden");
  } else {
    unreadBadge.classList.add("hidden");
  }

  $("status-tabs").querySelectorAll(".seg-btn").forEach((btn) => {
    btn.classList.toggle("active", (btn.dataset.status || "") === state.filterStatus);
  });

  const unreadBar = $("unread-bar");
  if (state.filterStatus === "unread" && state.totalUnread > 0) {
    $("unread-bar-text").textContent = `共 ${state.totalUnread} 条已完成未读`;
    unreadBar.classList.remove("hidden");
  } else {
    unreadBar.classList.add("hidden");
  }

  syncListMenuIndicator();
}

function renderProjectPills() {
  const btn = $("project-picker-btn");
  const label = $("project-picker-label");
  const activeProj = state.projects.find((p) => p.id === state.filterProject);
  if (activeProj) {
    label.textContent = activeProj.name;
    btn.classList.add("active");
  } else {
    label.textContent = "全部项目";
    btn.classList.remove("active");
  }

  if (!$("project-modal").classList.contains("hidden")) {
    renderProjectModalBody();
  }
}

function renderProjectModalBody() {
  const grid = $("project-grid");
  const allMeta = [];
  if (state.totalRunning > 0) allMeta.push(`<span class="project-opt-dot running">● ${state.totalRunning} 运行中</span>`);
  if (state.totalUnread > 0) allMeta.push(`<span class="project-opt-dot unread">● ${state.totalUnread} 未读</span>`);
  const allCard = `
    <button type="button" class="project-opt all-opt ${!state.filterProject ? "active" : ""}" data-pid="">
      <span class="project-opt-name">全部项目</span>
      <span class="project-opt-meta">${allMeta.join("") || "查看全量"}</span>
    </button>`;

  const cards = state.projects.map((p) => {
    const active = state.filterProject === p.id;
    const parts = [`<span>${p.total || 0} 条</span>`];
    if (p.running > 0) parts.push(`<span class="project-opt-dot running">● ${p.running}</span>`);
    if (p.unread > 0) parts.push(`<span class="project-opt-dot unread">● ${p.unread}</span>`);
    return `
      <button type="button" class="project-opt ${active ? "active" : ""}" data-pid="${escapeHtml(p.id)}">
        <span class="project-opt-name">${escapeHtml(p.name)}</span>
        <span class="project-opt-meta">${parts.join("")}</span>
      </button>`;
  });

  grid.innerHTML = allCard + cards.join("");
}

function openProjectModal() {
  renderProjectModalBody();
  $("project-modal").classList.remove("hidden");
}

function renderConversationList() {
  const el = $("conv-list");
  if (!state.conversations.length) {
    el.innerHTML = `<div class="empty-state">当前筛选条件下没有会话</div>`;
    return;
  }

  el.innerHTML = state.conversations
    .map((c) => {
      const isWaiting = Boolean(c.waiting_input);
      const isRunning = c.status === "running";
      const isUnread = !isRunning && !isWaiting && Boolean(c.unread);
      const subTag =
        c.subagent_count > 0
          ? `<span class="tag">${c.running_subagent_count > 0 ? "● " : ""}${c.subagent_count} 子代理</span>`
          : "";
      const pinTag = c.pinned ? `<span class="tag pin-tag">置顶</span>` : "";
      const waitTag = isWaiting ? `<span class="tag waiting-tag">等你拍板</span>` : "";
      const errTag = !isWaiting && c.has_recent_error ? `<span class="tag err-tag">出错</span>` : "";
      const runLabel =
        c.status_detail === "bg_task_running"
          ? "后台运行中"
          : c.status_detail === "subagent_running"
          ? "子代理运行中"
          : "运行中";
      const runTag = isRunning && !isWaiting ? `<span class="tag running-tag">${runLabel}</span>` : "";
      const unreadTag = isUnread ? `<span class="tag unread-tag">已完成 · 未读</span>` : "";
      const cardStateCls = isWaiting ? "waiting" : isRunning ? "running" : isUnread ? "unread" : "";
      const dotStateCls = isWaiting ? "waiting" : isRunning ? "running" : isUnread ? "unread" : "";
      const previewText =
        isWaiting && c.pending_question_preview
          ? `待确认：${c.pending_question_preview}`
          : c.preview && c.preview !== c.title
          ? c.preview
          : "";
      const preview = previewText
        ? `<div class="conv-card-preview${isWaiting ? " waiting-preview" : ""}">${escapeHtml(previewText)}</div>`
        : "";
      const replyTs = c.last_reply_time || c.last_modified_time || "";
      const timeLabel = formatCompactTime(replyTs);
      return `
        <button type="button" class="conv-card ${cardStateCls}" data-cid="${escapeHtml(c.id)}">
          <div class="conv-card-top">
            <div class="conv-card-title">
              <span class="dot ${dotStateCls}"></span>
              <span>${escapeHtml(c.title)}</span>
            </div>
            ${timeLabel ? `<span class="conv-card-time" data-ts="${escapeHtml(replyTs)}" title="最近回复时间">${escapeHtml(timeLabel)}</span>` : ""}
          </div>
          <div class="conv-card-meta">
            ${pinTag}
            ${waitTag}
            ${runTag}
            ${errTag}
            ${unreadTag}
            <span class="tag">${escapeHtml(c.project_name)}</span>
            <span class="tag">${c.step_count} 步</span>
            ${subTag}
          </div>
          ${preview}
        </button>`;
    })
    .join("");
  syncNativeWatchState();
}

function syncNativeActiveConversation(cid) {
  if (!window.AndroidBridge || typeof window.AndroidBridge.setActiveConversation !== "function") {
    return;
  }
  try {
    window.AndroidBridge.setActiveConversation(String(cid || ""));
  } catch {}
}

function syncNativeWatchState(forceActive = false) {
  if (!window.AndroidBridge || typeof window.AndroidBridge.setWatching !== "function") return;
  const activeCount =
    (state.totalRunning || 0) +
    (state.allConversations || []).filter((c) => c.waiting_input).length +
    (state.activeDetail?.meta?.status === "running" || state.activeDetail?.meta?.waiting_input ? 1 : 0);
  const effectiveCount = forceActive ? Math.max(1, activeCount) : activeCount;
  try {
    window.AndroidBridge.setWatching(effectiveCount > 0, effectiveCount);
  } catch {}
}

function getNativeAppStatus() {
  if (!window.AndroidBridge || typeof window.AndroidBridge.getAppStatus !== "function") {
    return null;
  }
  try {
    return JSON.parse(window.AndroidBridge.getAppStatus() || "{}");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Detail View Rendering
// ---------------------------------------------------------------------------

async function openDetail(cid, prefetchedDetail = null) {
  stopHandoffPoll();
  state.detailAbortCtrl?.abort();
  state.detailAbortCtrl = null;
  state.detailRefreshing = false;
  state.detailRefreshPending = false;
  if (state.activeConvId && state.activeConvId !== cid) {
    clearAttachmentQueue("msg", false);
  }
  if (state.lastDetailConvId && state.lastDetailConvId !== cid) {
    clearCopyTextStore();
    clearActivityRenderCache();
  }
  state.lastDetailConvId = cid;
  const reqSeq = ++state.detailReqSeq;
  const openScrollMode =
    state.pendingOpenScrollMode && state.pendingOpenScrollMode.cid === cid
      ? state.pendingOpenScrollMode.mode
      : "bottom";
  state.pendingOpenScrollMode = null;
  state.detailLoading = true;
  state.activeConvId = cid;
  if (state.usageCid !== cid) {
    state.usageData = null;
    state.usageCid = null;
    state.usageLoading = false;
    state.usageError = null;
    state.usageSubagentsExpanded = false;
  }
  state.autoStickBottom = openScrollMode === "bottom";
  state.subagentPanelOpen = false;
  syncNativeActiveConversation(cid);
  patchLocalConversation(cid, { unread: false });
  $("list-view").classList.add("hidden");
  $("detail-view").classList.remove("hidden");
  $("detail-view").classList.remove("reading");
  $("detail-view").classList.add("agents-folded");
  $("handoff-banner").classList.add("hidden");
  $("subagent-strip").classList.add("hidden");
  $("show-agents").classList.add("hidden");
  $("subagent-panel")?.classList.add("hidden");
  const msgContainer = $("chat-messages");
  msgContainer.dataset.convId = "";
  if (!prefetchedDetail) {
    msgContainer.innerHTML = `<div class="empty-state">加载对话中…</div>`;
  }
  connectSSE(cid);

  let ctrl = null;
  try {
    let detail = prefetchedDetail;
    if (!detail) {
      ctrl = new AbortController();
      state.detailAbortCtrl = ctrl;
      detail = await api(`/api/conversations/${encodeURIComponent(cid)}?limit=50&mark_read=1`, {
        signal: ctrl.signal,
      });
    }
    if (state.activeConvId !== cid || reqSeq !== state.detailReqSeq) return;
    state.activeDetail = detail;
    patchLocalFromMeta(cid, detail.meta);
    renderDetailHeader(detail);
    renderContextStats(detail);
    renderHandoffBanner(detail.active_handoff);
    updateLoadMore(detail);
    renderMessages(detail.items || [], openScrollMode);
    syncNativeWatchState();
  } catch (err) {
    if (err?.name === "AbortError") return;
    if (state.activeConvId !== cid || reqSeq !== state.detailReqSeq) return;
    showToast(err.message);
    $("chat-messages").innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
  } finally {
    if (ctrl && state.detailAbortCtrl === ctrl) {
      state.detailAbortCtrl = null;
    }
    if (reqSeq === state.detailReqSeq) {
      state.detailLoading = false;
    }
  }
}

async function refreshActiveConversation() {
  const cid = state.activeConvId;
  if (!cid || state.detailLoading) return;
  if (state.detailRefreshing) {
    state.detailRefreshPending = true;
    return;
  }
  const reqSeq = state.detailReqSeq;
  const scrollEl = $("chat-scroll");
  const nearBottom =
    scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 100;
  const ctrl = new AbortController();
  state.detailAbortCtrl = ctrl;
  state.detailRefreshing = true;
  try {
    const curCount = state.activeDetail?.items?.length || 50;
    const markParam = nearBottom ? "&mark_read=1" : "";

    const detail = await api(
      `/api/conversations/${encodeURIComponent(cid)}?limit=${Math.max(50, curCount)}${markParam}`,
      { signal: ctrl.signal }
    );
    if (state.activeConvId !== cid || reqSeq !== state.detailReqSeq) return;
    state.activeDetail = detail;
    patchLocalFromMeta(cid, detail.meta);
    renderDetailHeader(detail);
    renderContextStats(detail);
    if (detail.active_handoff) {
      renderHandoffBanner(detail.active_handoff);
    }
    updateLoadMore(detail);
    renderMessages(detail.items || [], nearBottom ? "bottom" : "none");
    syncNativeWatchState();
    if (!nearBottom) {
      $("scroll-bottom-btn").classList.remove("hidden");
    }
  } catch {
    // Ignore transient poll errors and AbortError
  } finally {
    if (state.detailAbortCtrl === ctrl) {
      state.detailAbortCtrl = null;
    }
    state.detailRefreshing = false;
    if (state.detailRefreshPending && state.activeConvId === cid && !state.detailLoading) {
      state.detailRefreshPending = false;
      refreshActiveConversation();
    }
  }
}

function renderSubagentPanel(subagents) {
  const panel = $("subagent-panel");
  if (!panel) return;
  if (!state.subagentPanelOpen || !subagents || !subagents.length) {
    panel.classList.add("hidden");
    panel.innerHTML = "";
    return;
  }
  panel.innerHTML = subagents
    .map((sa) => {
      const isRun = sa.status === "running";
      const isWait = Boolean(sa.waiting_input);
      const isErr = Boolean(sa.has_error);
      const dotCls = isWait ? "waiting" : isRun ? "running" : isErr ? "error" : "";
      const timeTxt = formatCompactTime(sa.last_reply_time || sa.last_modified_time);
      const badges = [];
      if (isWait) badges.push(`<span class="sa-badge waiting">待确认</span>`);
      else if (isRun) badges.push(`<span class="sa-badge running">运行中</span>`);
      if (isErr) badges.push(`<span class="sa-badge err">报错</span>`);
      if (sa.last_tool) badges.push(`<span class="sa-badge tool">⚙ ${escapeHtml(sa.last_tool)}</span>`);
      const summary = sa.has_error && sa.last_error
        ? sa.last_error
        : sa.last_summary || "等待输出…";
      return `
        <button type="button" class="sa-card ${isRun ? "running" : ""} ${isErr ? "error" : ""}" data-jump-cid="${escapeHtml(sa.id)}">
          <div class="sa-card-top">
            <span class="sa-card-title"><span class="dot ${dotCls}"></span><span>${escapeHtml(sa.title)}</span></span>
            <span class="sa-card-meta">${sa.step_count || 0} 步${timeTxt ? ` · ${escapeHtml(timeTxt)}` : ""}</span>
          </div>
          ${badges.length ? `<div class="sa-card-badges">${badges.join("")}</div>` : ""}
          <div class="sa-card-summary">${escapeHtml(summary)}</div>
        </button>`;
    })
    .join("");
  panel.classList.remove("hidden");
}

function renderDetailHeader(detail) {
  const m = detail.meta;
  $("detail-title").textContent = m.title;
  const subParts = [m.project_name, `${m.step_count} 步`, formatCompactTime(m.last_reply_time || m.last_modified_time)].filter(Boolean);
  $("detail-subtitle").textContent = subParts.join(" · ");

  const isWaiting = Boolean(m.waiting_input);
  const isRunning = m.status === "running";
  const isStopPending = Boolean(isRunning && m.stop_pending);
  const dot = $("detail-status-dot");
  dot.className = `dot ${isWaiting ? "waiting" : isStopPending ? "cancelling" : isRunning ? "running" : m.status === "cancelling" ? "cancelling" : ""}`;

  const banner = $("running-banner");
  banner.classList.toggle("hidden", !isWaiting && !isStopPending);
  banner.classList.toggle("waiting", isWaiting);
  banner.classList.toggle("stopping", isStopPending && !isWaiting);
  const bannerTxt = $("running-banner-text");
  if (bannerTxt && (isWaiting || isStopPending)) {
    bannerTxt.textContent = isWaiting
      ? "桌面端正在等待你确认选项（ask_question）…"
      : "已下发急停，等待当前步结束刹停…";
  }

  const stopBtn = $("stop-conv-btn");
  const stopLabel = $("stop-conv-label");
  if (stopBtn && stopLabel) {
    const showStop = isRunning && !isWaiting && state.canStop;
    stopBtn.classList.toggle("hidden", !showStop);
    stopBtn.classList.toggle("pending", isStopPending);
    stopBtn.disabled = isStopPending || Boolean(state.stoppingConvId === m.id);
    stopLabel.textContent = isStopPending ? "急停中" : "急停";
  }

  const arts = detail.artifacts || [];
  $("artifacts-btn").classList.toggle("hidden", arts.length === 0);
  $("artifacts-badge").textContent = String(arts.length);

  // Subagent / parent navigation strip + expandable progress panel
  const strip = $("subagent-strip");
  const subagents = m.subagents || [];
  const links = [];
  const folded = $("detail-view").classList.contains("agents-folded");
  $("show-agents").classList.toggle("hidden", !folded || !subagents.length);
  $("show-agents").textContent = `子代理 ${subagents.length}`;
  if (subagents.length && !folded) {
    links.push(`<button type="button" class="link-btn" data-fold-agents aria-label="收起子代理栏">收起</button>`);
  }
  if (m.parent_conversation_id) {
    links.push(
      `<button type="button" class="pill active" data-jump-cid="${escapeHtml(m.parent_conversation_id)}">↑ 返回主会话</button>`
    );
  }
  if (subagents.length > 0) {
    const runningSubCount = subagents.filter((sa) => sa.status === "running").length;
    const toggleLabel = runningSubCount > 0
      ? `子代理进度 ${runningSubCount}/${subagents.length} ${state.subagentPanelOpen ? "▴" : "▾"}`
      : `子代理 ${subagents.length} ${state.subagentPanelOpen ? "▴" : "▾"}`;
    links.push(
      `<button type="button" class="pill subagent-toggle-pill ${state.subagentPanelOpen ? "active" : ""}" data-toggle-sa-panel="1">${escapeHtml(toggleLabel)}</button>`
    );
  }
  for (const sa of subagents) {
    const toolHint = sa.status === "running" && sa.last_tool ? ` · ${sa.last_tool}` : "";
    const saDotCls = sa.waiting_input ? "waiting" : sa.status === "running" ? "running" : sa.has_error ? "error" : "";
    links.push(
      `<button type="button" class="pill" data-jump-cid="${escapeHtml(sa.id)}"><span class="dot ${saDotCls}"></span>${escapeHtml(sa.title.slice(0, 22))}${escapeHtml(toolHint)}</button>`
    );
  }
  if (links.length && !(folded && subagents.length)) {
    strip.innerHTML = links.join("");
    strip.classList.remove("hidden");
  } else {
    strip.classList.add("hidden");
  }
  renderSubagentPanel(subagents);

  // Protect subagent view from accidental message sends (opt-in unlock)
  const isSubagentView = Boolean(m.parent_conversation_id);
  const unlocked = Boolean(state.subagentComposerUnlocked[m.id]);
  const roBar = $("subagent-readonly-bar");
  const compInner = $("composer-inner");
  if (roBar && compInner) {
    const hideComposer = isSubagentView && !unlocked;
    roBar.classList.toggle("hidden", !hideComposer);
    compInner.classList.toggle("hidden", hideComposer);
  }
}

function renderContextStats(detail) {
  const pill = $("ctx-pill");
  const usageEl = $("ctx-usage-text");
  const cacheEl = $("ctx-cache-text");
  const fillEl = $("ctx-fill");
  const cs = detail?.context_stats;

  if (!cs || (!cs.planner_turns && !cs.just_compacted)) {
    pill.classList.add("hidden");
    return;
  }

  pill.classList.remove("hidden", "warn", "danger", "compacted");

  let pct = 0;
  if (cs.just_compacted) {
    pill.classList.add("compacted");
    usageEl.textContent = "已压缩";
    cacheEl.textContent = cs.checkpoint_count > 1 ? `第${cs.checkpoint_count}次` : "待下轮";
    pct = 6;
  } else {
    const ctx = cs.context_tokens || 0;
    const lim = cs.context_limit || 0;
    if (lim > 0) {
      pct = Math.min(100, Math.round((ctx / lim) * 100));
      usageEl.textContent = `${formatTokens(ctx)}/${formatTokens(lim)} ${pct}%`;
      if (pct >= 85) pill.classList.add("danger");
      else if (pct >= 70) pill.classList.add("warn");
    } else {
      usageEl.textContent = `上下文 ${formatTokens(ctx)}`;
      pct = 0;
    }
    cacheEl.textContent =
      cs.total_cache_hit_rate !== null && cs.total_cache_hit_rate !== undefined
        ? `命中 ${formatPercent(cs.total_cache_hit_rate)}`
        : "";
  }

  fillEl.style.width = `${pct}%`;

  if (!$("ctx-modal").classList.contains("hidden")) {
    renderContextModalBody(cs);
  }
}

function renderContextModalBody(cs) {
  const body = $("ctx-modal-body");
  if (!cs) {
    body.innerHTML = `<div class="empty-state">暂无上下文统计</div>`;
    return;
  }

  const lim = cs.context_limit || 0;
  const ctx = cs.context_tokens || 0;
  const pct = lim > 0 && !cs.just_compacted ? Math.min(100, (ctx / lim) * 100) : 0;
  const barCls = pct >= 85 ? "danger" : pct >= 70 ? "warn" : "";
  const remaining = lim > 0 && !cs.just_compacted ? Math.max(0, lim - ctx) : null;

  const headline = cs.just_compacted
    ? `刚刚完成压缩（前 ${formatTokens(cs.last_pre_compact_tokens)}）`
    : lim > 0
    ? `${formatTokens(ctx)} / ${formatTokens(lim)} (${pct.toFixed(1)}%)`
    : `${formatTokens(ctx)} tokens`;

  const windowSubline = cs.just_compacted
    ? `等待下轮重算 · 已压缩 ${cs.checkpoint_count || 0} 次 · 主控 ${cs.planner_turns || 0} 轮`
    : remaining !== null
    ? `剩余 ${formatTokens(remaining)} · 已压缩 ${cs.checkpoint_count || 0} 次 · 主控 ${cs.planner_turns || 0} 轮`
    : `未设上限 · 已压缩 ${cs.checkpoint_count || 0} 次 · 主控 ${cs.planner_turns || 0} 轮`;

  const usage =
    state.usageCid === state.activeConvId && state.usageData ? state.usageData : null;

  let usageSubhead = "";
  let usageSummaryHtml = "";
  if (usage) {
    const t = usage.totals || {};
    const saCnt = Number(t.subagent_count || 0);
    const totTurns = Number(t.turns || 0);
    usageSubhead =
      saCnt > 0
        ? `${usage.is_subagent ? "当前" : "主控"} + ${saCnt} 子代理 · 共 ${totTurns} 轮`
        : `${usage.is_subagent ? "当前会话" : "仅主控"} · ${totTurns} 轮`;

    let roleSplitHtml = `<div class="ctx-split-empty">尚无子代理调用</div>`;
    if (saCnt > 0) {
      const mainRole = usage.roles?.main || {};
      const subRole = usage.roles?.subagents || {};
      const mainTot = Number(mainRole.total_tokens || 0);
      const subTot = Number(subRole.total_tokens || 0);
      const bothTot = mainTot + subTot;
      const mainPct = bothTot > 0 ? Math.round((mainTot / bothTot) * 100) : 0;
      const subPct = bothTot > 0 ? 100 - mainPct : 0;
      roleSplitHtml = `
        <div class="ctx-split-wrap">
          <div class="ctx-split-bar" aria-label="主控与子代理占比">
            <span class="ctx-split-main" style="width:${mainPct}%"></span>
            <span class="ctx-split-sub" style="width:${subPct}%"></span>
          </div>
          <div class="ctx-split-legend">
            <span class="ctx-legend-item"><i class="ctx-dot-main"></i>主控 ${mainPct}% (${mainRole.turns || 0}轮)</span>
            <span class="ctx-legend-item"><i class="ctx-dot-sub"></i>子代理 ${subPct}% (${subRole.turns || 0}轮)</span>
          </div>
        </div>
      `;
    }

    usageSummaryHtml = `
      <div class="ctx-card">
        ${
          state.usageError
            ? `<div class="ctx-inline-error"><span>刷新失败：${escapeHtml(state.usageError)}</span><button type="button" id="ctx-usage-retry-btn" class="ctx-inline-retry">重试</button></div>`
            : ""
        }
        <div class="ctx-total-row">
          <div class="ctx-total-main">
            <span class="ctx-big-num">${escapeHtml(formatTokens(t.total_tokens))}</span>
            <span class="ctx-unit">tokens</span>
          </div>
          <span class="ctx-rate-badge">总命中 ${escapeHtml(formatPercent(t.cache_hit_rate, 1))}</span>
        </div>
        <div class="ctx-mini-grid">
          <div class="ctx-mini-stat">
            <span class="ctx-mini-label">新增输入</span>
            <span class="ctx-mini-val">${escapeHtml(formatTokens(t.input_tokens))}</span>
          </div>
          <div class="ctx-mini-stat">
            <span class="ctx-mini-label">缓存命中</span>
            <span class="ctx-mini-val">${escapeHtml(formatTokens(t.cache_read_tokens))}</span>
          </div>
          <div class="ctx-mini-stat">
            <span class="ctx-mini-label">总输出</span>
            <span class="ctx-mini-val">${escapeHtml(formatTokens(t.output_tokens))}</span>
          </div>
        </div>
        ${roleSplitHtml}
      </div>
    `;
  } else if (state.usageLoading) {
    usageSubhead = "统计中…";
    usageSummaryHtml = `<div class="ctx-card ctx-state-card"><span class="ctx-note">正在汇总整会话与子代理 Token 用量…</span></div>`;
  } else if (state.usageError) {
    usageSummaryHtml = `
      <div class="ctx-card ctx-state-card ctx-error-card">
        <span class="ctx-note">用量加载失败：${escapeHtml(state.usageError)}</span>
        <button type="button" id="ctx-usage-retry-btn" class="btn-outline btn-sm">重试</button>
      </div>
    `;
  } else {
    usageSummaryHtml = `<div class="ctx-card ctx-state-card"><span class="ctx-note">点击刷新获取整会话累计用量</span></div>`;
  }

  let layer3Html = "";
  if (usage) {
    const byModel = usage.by_model || [];
    const byModelHtml = byModel.length
      ? byModel
          .map((row) => {
            const isMain = row.role === "main";
            const roleLabel = isMain
              ? "主控"
              : row.session_count > 1
              ? `子代理×${row.session_count}`
              : "子代理";
            return `
              <div class="ctx-model-card">
                <div class="ctx-model-top">
                  <div class="ctx-model-id">
                    <span class="ctx-role-badge ${isMain ? "main" : "subagent"}">${escapeHtml(roleLabel)}</span>
                    <span class="ctx-model-name">${escapeHtml(row.model || "unknown")}</span>
                  </div>
                  <span class="ctx-model-tot">${escapeHtml(formatTokens(row.total_tokens))} · ${row.turns || 0}轮</span>
                </div>
                <div class="ctx-model-metrics">
                  <span>新增 ${escapeHtml(formatTokens(row.input_tokens))}</span>
                  <span>缓存 ${escapeHtml(formatTokens(row.cache_read_tokens))} (${escapeHtml(formatPercent(row.cache_hit_rate, 0))})</span>
                  <span>输出 ${escapeHtml(formatTokens(row.output_tokens))}</span>
                </div>
              </div>
            `;
          })
          .join("")
      : `<div class="ctx-card ctx-state-card"><span class="ctx-note">暂无模型调用记录</span></div>`;

    const subagents = usage.subagents || [];
    let subagentsSectionHtml = "";
    if (subagents.length > 0) {
      const subagentsListHtml = state.usageSubagentsExpanded
        ? `<div class="ctx-sa-list">${subagents
            .map((sa) => {
              const dotCls =
                sa.status === "running"
                  ? "running"
                  : sa.status === "cancelling"
                  ? "cancelling"
                  : sa.killed || sa.status === "killed"
                  ? "killed"
                  : "";
              const modelsText =
                sa.models && sa.models.length ? sa.models.join(", ") : "暂无模型记录";
              const saLabel = sa.title || sa.agent_name || (sa.id || "").slice(0, 8);
              const agentTag =
                sa.agent_name && sa.agent_name !== saLabel
                  ? `<span class="ctx-sa-agent">${escapeHtml(sa.agent_name)}</span>`
                  : "";
              const killedTag =
                sa.killed || sa.status === "killed"
                  ? `<span class="ctx-sa-killed">已终止</span>`
                  : "";
              return `
                <button type="button" class="ctx-sa-item" data-jump-cid="${escapeHtml(sa.id)}">
                  <div class="ctx-sa-top">
                    <div class="ctx-sa-title-wrap">
                      <span class="dot ${dotCls}"></span>
                      <span class="ctx-sa-title">${escapeHtml(saLabel)}</span>
                      ${agentTag}
                      ${killedTag}
                    </div>
                    <span class="ctx-sa-tot">${escapeHtml(formatTokens(sa.total_tokens))} · ${sa.turns || 0}轮</span>
                  </div>
                  <div class="ctx-sa-model">${escapeHtml(modelsText)}</div>
                  <div class="ctx-model-metrics">
                    <span>新增 ${escapeHtml(formatTokens(sa.input_tokens))}</span>
                    <span>缓存 ${escapeHtml(formatTokens(sa.cache_read_tokens))} (${escapeHtml(formatPercent(sa.cache_hit_rate, 0))})</span>
                    <span>输出 ${escapeHtml(formatTokens(sa.output_tokens))}</span>
                  </div>
                </button>
              `;
            })
            .join("")}</div>`
        : "";

      subagentsSectionHtml = `
        <div class="ctx-sa-block">
          <button type="button" id="ctx-subagents-toggle" class="ctx-collapse-btn" aria-expanded="${
            state.usageSubagentsExpanded ? "true" : "false"
          }">
            <span>子代理明细（${subagents.length}）</span>
            <span>${state.usageSubagentsExpanded ? "▾" : "▸"}</span>
          </button>
          ${subagentsListHtml}
        </div>
      `;
    }

    layer3Html = `
      <section class="ctx-section">
        <div class="ctx-sec-head">
          <span class="ctx-sec-title">分模型明细</span>
        </div>
        <div class="ctx-model-list">${byModelHtml}</div>
        ${subagentsSectionHtml}
      </section>
    `;
  }

  body.innerHTML = `
    <section class="ctx-section">
      <div class="ctx-sec-head">
        <span class="ctx-sec-title">当前窗口</span>
        <span class="ctx-model-badge">${escapeHtml(cs.model || "未知模型")}</span>
      </div>
      <div class="ctx-card">
        <div class="ctx-window-top">
          <span class="ctx-big-num">${escapeHtml(headline)}</span>
        </div>
        ${
          lim > 0
            ? `<div class="ctx-bar-lg ${barCls}"><span style="width:${pct.toFixed(1)}%"></span></div>`
            : ""
        }
        <div class="ctx-subline">${escapeHtml(windowSubline)}</div>
        <div class="ctx-mini-grid">
          <div class="ctx-mini-stat">
            <span class="ctx-mini-label">本轮新增</span>
            <span class="ctx-mini-val">${escapeHtml(formatTokens(cs.last_input_tokens))}</span>
          </div>
          <div class="ctx-mini-stat">
            <span class="ctx-mini-label">本轮命中</span>
            <span class="ctx-mini-val">${escapeHtml(formatTokens(cs.last_cache_read_tokens))} <span class="ctx-inline-rate">${escapeHtml(formatPercent(cs.last_cache_hit_rate, 0))}</span></span>
          </div>
          <div class="ctx-mini-stat">
            <span class="ctx-mini-label">本轮输出</span>
            <span class="ctx-mini-val">${escapeHtml(formatTokens(cs.last_output_tokens))}</span>
          </div>
        </div>
      </div>
    </section>

    <section class="ctx-section">
      <div class="ctx-sec-head">
        <div class="ctx-sec-title-wrap">
          <span class="ctx-sec-title">累计消耗</span>
          ${usageSubhead ? `<span class="ctx-sec-sub">${escapeHtml(usageSubhead)}</span>` : ""}
        </div>
        <button type="button" id="ctx-usage-refresh-btn" class="btn-ghost ctx-refresh-btn" ${
          state.usageLoading ? "disabled" : ""
        }>
          ${state.usageLoading ? "刷新中…" : "刷新"}
        </button>
      </div>
      ${usageSummaryHtml}
    </section>

    ${layer3Html}

    <section class="ctx-section ctx-handoff-wrap">
      <button type="button" id="ctx-start-handoff-btn" class="${
        pct >= 75 ? "btn-primary" : "btn-outline"
      } btn-block" ${state.activeDetail?.meta?.status === "running" ? "disabled" : ""}>
        一键接力（生成交接摘要并开新会话）
      </button>
      <div class="ctx-note">
        ${
          state.activeDetail?.meta?.status === "running"
            ? "当前会话仍在运行，结束后即可发起一键接力。"
            : "锁屏可用：提炼精简交接单后，在同项目以 0% 上下文新开会话。"
        }
      </div>
    </section>
  `;
}

function renderHandoffBanner(job) {
  const banner = $("handoff-banner");
  const dot = $("handoff-banner-dot");
  const txt = $("handoff-banner-text");
  const actions = $("handoff-banner-actions");

  if (!job || job.source_conversation_id !== state.activeConvId) {
    banner.classList.add("hidden");
    return;
  }

  banner.classList.remove("hidden", "error");
  if (job.status === "running") {
    dot.className = "dot running";
    txt.textContent = `${job.message || "正在接力…"} (${job.elapsed_sec || 0}s)`;
    actions.innerHTML = "";
    scheduleHandoffPoll(job.id);
    return;
  }

  stopHandoffPoll();
  if (job.status === "done" && job.new_conversation_id) {
    dot.className = "dot";
    dot.style.background = "var(--green)";
    txt.textContent = "已接力至全新 0% 上下文会话";
    actions.innerHTML = `<button type="button" class="btn-primary btn-sm" data-jump-cid="${escapeHtml(
      job.new_conversation_id
    )}">进入新会话 →</button>`;
    if (state.handoffAutoJumpJobId === job.id) {
      state.handoffAutoJumpJobId = "";
      showToast("接力完成，正在进入新会话");
      location.hash = `#/c/${job.new_conversation_id}`;
    }
    return;
  }

  if (job.status === "failed") {
    banner.classList.add("error");
    dot.className = "dot";
    dot.style.background = "var(--red)";
    txt.textContent = job.error || "接力失败";
    actions.innerHTML = `<button type="button" class="btn-ghost btn-sm" id="dismiss-handoff-btn">关闭</button>`;
  }
}

function scheduleHandoffPoll(jobId) {
  stopHandoffPoll();
  state.handoffPollTimer = setTimeout(async () => {
    try {
      const data = await api(`/api/handoffs/${encodeURIComponent(jobId)}`);
      if (data.job) {
        renderHandoffBanner(data.job);
      }
    } catch {
      // Retry gently if transient
      if (state.activeConvId) {
        scheduleHandoffPoll(jobId);
      }
    }
  }, 1500);
}

async function fetchConversationUsage(cid, { force = false } = {}) {
  if (!cid) return;
  if (state.usageLoading && state.usageCid === cid) return;
  if (!force && state.usageCid === cid && state.usageData) return;

  state.usageCid = cid;
  state.usageLoading = true;
  state.usageError = null;
  if (!$("ctx-modal").classList.contains("hidden")) {
    renderContextModalBody(state.activeDetail?.context_stats);
  }

  try {
    const data = await api(`/api/conversations/${encodeURIComponent(cid)}/usage`);
    if (cid !== state.activeConvId || state.usageCid !== cid) return;
    state.usageData = data;
    state.usageError = null;
  } catch (err) {
    if (cid !== state.activeConvId || state.usageCid !== cid) return;
    state.usageError = err.message || "获取用量失败";
  } finally {
    if (cid === state.activeConvId && state.usageCid === cid) {
      state.usageLoading = false;
      if (!$("ctx-modal").classList.contains("hidden")) {
        renderContextModalBody(state.activeDetail?.context_stats);
      }
    }
  }
}

function openContextModal() {
  const cid = state.activeConvId;
  const cs = state.activeDetail?.context_stats;
  if (!cid || !cs) return;
  $("ctx-modal").classList.remove("hidden");
  renderContextModalBody(cs);
  const isRunning = state.activeDetail?.meta?.status === "running";
  const hasCached = state.usageCid === cid && Boolean(state.usageData);
  fetchConversationUsage(cid, { force: isRunning || !hasCached });
}

function formatQuotaWindowLabel(bucket) {
  const win = String(bucket?.window || "").toLowerCase();
  if (win === "5h") return "5 小时限额剩余";
  if (win === "weekly") return "本周限额剩余";
  return bucket?.name || "剩余额度";
}

function formatQuotaResetLine(bucket) {
  if (!bucket?.reset_active || !bucket?.reset_time) {
    return (bucket?.remaining_fraction ?? 0) >= 0.999
      ? "满额 · 尚未进入计时窗口"
      : "暂无重置时间";
  }
  const dt = new Date(bucket.reset_time);
  if (Number.isNaN(dt.getTime())) return `重置：${bucket.reset_time}`;

  const now = new Date();
  const diffMs = dt.getTime() - now.getTime();
  const pad = (n) => String(n).padStart(2, "0");
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  const timePart = sameDay
    ? `今天 ${pad(dt.getHours())}:${pad(dt.getMinutes())}`
    : `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;

  if (diffMs <= 0) {
    return `预计重置：${timePart}（即将刷新）`;
  }
  const totalMin = Math.ceil(diffMs / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  let rel = "";
  if (days > 0) rel = `${days}天${hours}小时后`;
  else if (hours > 0) rel = `${hours}小时${mins}分后`;
  else rel = `${mins}分钟后`;
  return `重置时间：${timePart}（${rel}）`;
}

function formatQuotaFetchedAt(tsSec) {
  const ts = Number(tsSec || 0);
  if (!ts) return "尚未查询";
  const dt = new Date(ts * 1000);
  if (Number.isNaN(dt.getTime())) return "已查询";
  const pad = (n) => String(n).padStart(2, "0");
  return `上次查询：${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
}

function renderQuotaModal() {
  const body = $("quota-modal-body");
  if (!body) return;

  const snap = state.quotaSnapshot;
  const loading = state.quotaLoading || Boolean(snap?.in_flight);
  const available = snap ? snap.available !== false : state.canCheckQuota;
  const groups = snap?.data?.groups;
  const hasData = Array.isArray(groups) && groups.length > 0;
  const errText = snap?.error ? String(snap.error) : "";

  if (!available) {
    body.innerHTML = `
      <div class="quota-empty-card">
        <div class="quota-group-name">本机未检测到官方 agy CLI</div>
        <div class="ctx-note">额度查询仅通过官方只读命令 <code>agy usage --json</code> 实现，不读取 OAuth 凭据。请在电脑端安装并登录 <code>agy</code> CLI 后重启 Sidecar 再试。</div>
      </div>
    `;
    return;
  }

  const errHtml = errText
    ? `<div class="quota-error-box">${escapeHtml(errText)}</div>`
    : "";

  if (!hasData) {
    body.innerHTML = `
      ${errHtml}
      <div class="quota-empty-card">
        <div class="quota-group-name">${loading ? "正在查询官方额度…" : "手动查询账号额度"}</div>
        <div class="ctx-note">
          ${
            loading
              ? "正在调用官方 agy usage --json（通常需 5–8 秒，不消耗 Token）…"
              : "仅在您点击查询时调用一次官方只读命令 agy usage --json，不自动轮询、不消耗 Token。"
          }
        </div>
        <button type="button" id="quota-refresh-btn" class="btn-primary btn-block" ${loading ? "disabled" : ""}>
          ${loading ? "查询中…" : "立即查询额度"}
        </button>
      </div>
    `;
    return;
  }

  const cardsHtml = groups
    .map((g) => {
      const bucketsHtml = (g.buckets || [])
        .map((b) => {
          const pct = Math.max(0, Math.min(100, Number(b.remaining_percent ?? 0)));
          const levelCls = pct <= 20 ? "danger" : pct <= 50 ? "warn" : "";
          const pctText = Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
          return `
            <div class="quota-bucket">
              <div class="quota-bucket-row">
                <span class="quota-bucket-label">${escapeHtml(formatQuotaWindowLabel(b))}</span>
                <span class="quota-bucket-pct ${levelCls}">${escapeHtml(pctText)}</span>
              </div>
              <div class="quota-bar ${levelCls}"><span style="width:${pct.toFixed(1)}%"></span></div>
              <div class="quota-bucket-reset">${escapeHtml(formatQuotaResetLine(b))}</div>
            </div>
          `;
        })
        .join("");

      return `
        <div class="quota-group-card">
          <div class="quota-group-head">
            <div class="quota-group-name">${escapeHtml(g.name || "模型池")}</div>
            ${
              g.description
                ? `<div class="quota-group-desc">${escapeHtml(g.description)}</div>`
                : ""
            }
          </div>
          ${bucketsHtml}
        </div>
      `;
    })
    .join("");

  body.innerHTML = `
    <div class="quota-toolbar">
      <span class="quota-meta">${escapeHtml(formatQuotaFetchedAt(snap?.fetched_at))}</span>
      <button type="button" id="quota-refresh-btn" class="btn-primary btn-sm" ${loading ? "disabled" : ""}>
        ${loading ? "查询中…" : "手动刷新"}
      </button>
    </div>
    ${errHtml}
    ${cardsHtml}
    <div class="ctx-note">数据来源：官方 <code>agy usage --json</code>（仅手动触发，无自动轮询，不消耗 Token）。</div>
  `;
}

async function openQuotaModal() {
  if (!state.canCheckQuota) return;
  const modal = $("quota-modal");
  if (!modal) return;
  modal.classList.remove("hidden");
  renderQuotaModal();
  try {
    const snap = await api("/api/quota");
    state.quotaSnapshot = snap;
    if (typeof snap.available === "boolean") {
      state.canCheckQuota = snap.available;
    }
    renderQuotaModal();
  } catch (err) {
    state.quotaSnapshot = {
      ...(state.quotaSnapshot || {}),
      available: state.canCheckQuota,
      error: err.message || "读取额度状态失败",
    };
    renderQuotaModal();
  }
}

async function refreshQuotaManual() {
  if (!state.canCheckQuota) return;
  if (state.quotaLoading) return;
  state.quotaLoading = true;
  if (state.quotaSnapshot) {
    state.quotaSnapshot = { ...state.quotaSnapshot, error: null };
  }
  renderQuotaModal();
  try {
    const snap = await api("/api/quota/refresh", { method: "POST", body: "{}" });
    state.quotaSnapshot = snap;
    if (typeof snap.available === "boolean") {
      state.canCheckQuota = snap.available;
    }
    if (snap.from_cache && snap.cooldown_remaining_sec > 0) {
      showToast(`刚刚已查询，${snap.cooldown_remaining_sec}s 后可再次刷新`, 2200);
    } else {
      showToast("额度已更新", 1500);
    }
  } catch (err) {
    state.quotaSnapshot = {
      ...(state.quotaSnapshot || {}),
      available: state.canCheckQuota,
      error: err.message || "查询额度失败",
    };
    showToast(err.message || "查询额度失败", 2600);
  } finally {
    state.quotaLoading = false;
    renderQuotaModal();
  }
}

function updateLoadMore(detail) {
  const wrap = $("load-more-wrap");
  if (detail.has_more) {
    $("load-more-btn").textContent = `加载更早记录（还有 ${detail.start_index} 条）`;
    wrap.classList.remove("hidden");
  } else {
    wrap.classList.add("hidden");
  }
}

function parseUserMessageAttachments(rawContent) {
  const text = String(rawContent || "");
  let idx = -1;
  let markerLen = 0;
  for (const marker of ATTACH_HEADER_MARKERS) {
    const pos = text.indexOf(marker);
    if (pos !== -1) {
      idx = pos;
      markerLen = marker.length;
      break;
    }
  }
  if (idx === -1) return { body: text, attachments: [] };
  const body = text.slice(0, idx).trim();
  const rest = text.slice(idx + markerLen).trim();
  const attachments = [];
  for (const line of rest.split("\n")) {
    const m = line.match(
      /^\d+\.\s+\[(图片|文件)\]\s+(.+?)\s+\(([^)]+)\):\s+.*[\\/]uploads[\\/](drafts|[0-9a-fA-F-]{36})[\\/]([^\s]+)$/
    );
    if (!m) continue;
    const isImage = m[1] === "图片";
    const name = m[2].trim();
    const sizeLabel = m[3].trim();
    const scope = m[4];
    const storedName = m[5];
    const url = `/api/uploads/${encodeURIComponent(scope)}/${encodeURIComponent(storedName)}`;
    attachments.push({ isImage, name, sizeLabel, url });
  }
  return { body, attachments };
}

function openImageLightbox(url, caption = "") {
  if (!url) return;
  $("lightbox-img").src = url;
  $("lightbox-caption").textContent = caption || "";
  $("image-lightbox").classList.remove("hidden");
}

function formatOptionLabel(rawOpt) {
  const s = String(rawOpt || "").trim();
  const m = s.match(/^\(Recommended\)\s*(.*)$/i);
  if (m) {
    return { recommended: true, text: m[1].trim() || s };
  }
  return { recommended: false, text: s };
}

function getAskCardKey(cid, stepIndex, aqIdx) {
  return `${cid || ""}:${stepIndex || 0}:${aqIdx || 0}`;
}

function renderAskQuestionCard(item, aq, aqIdx) {
  const questions = aq?.questions || [];
  if (!questions.length) return "";
  const cid = state.activeConvId || "";
  const cardKey = getAskCardKey(cid, aq.step_index || item.step_index, aqIdx);
  const answered = Boolean(aq.answered);

  if (answered) {
    const intercepted = Boolean(aq.intercepted);
    const qPreview = questions.map((q, i) => `${questions.length > 1 ? `Q${i + 1}: ` : ""}${q.question}`).join(" / ");
    const optsHtml = questions
      .map(
        (q, qi) => `
          <div class="ask-q-block">
            <div class="ask-q-title">${questions.length > 1 ? `Q${qi + 1}. ` : ""}${escapeHtml(q.question)}</div>
            <ul class="ask-ro-opts">${(q.options || [])
              .map((o) => `<li>${escapeHtml(o)}</li>`)
              .join("")}</ul>
          </div>`
      )
      .join("");
    return `
      <div class="ask-card ${intercepted ? "intercepted" : "answered"}">
        <div class="ask-card-head">
          <span class="ask-status-pill ${intercepted ? "intercepted" : "answered"}">${intercepted ? "已转文字提问" : "已确认"}</span>
          <span class="ask-head-summary">${escapeHtml(qPreview)}</span>
        </div>
        ${
          intercepted
            ? `<div class="ask-card-note">已自动拦截桌面端原生弹窗，避免手机端卡死；请看下方正文回复并直接发消息回应。</div>`
            : aq.answer_text
            ? `<div class="ask-answer-box">${escapeHtml(aq.answer_text)}</div>`
            : ""
        }
        <details class="ask-history-details">
          <summary>查看当时选项</summary>
          <div class="ask-history-body">${optsHtml}</div>
        </details>
      </div>`;
  }

  const selMap = state.askSelections[cardKey] || {};
  const qBlocksHtml = questions
    .map((q, qi) => {
      const selectedIdxs = Array.isArray(selMap[qi]) ? selMap[qi] : [];
      const multi = Boolean(q.is_multi_select);
      const optsHtml = (q.options || [])
        .map((opt, oi) => {
          const parsed = formatOptionLabel(opt);
          const isSel = selectedIdxs.includes(oi);
          return `
            <button
              type="button"
              class="ask-opt-btn ${isSel ? "selected" : ""}"
              data-ask-card="${escapeHtml(cardKey)}"
              data-ask-qi="${qi}"
              data-ask-oi="${oi}"
              data-ask-multi="${multi ? "1" : "0"}"
            >
              <span class="ask-opt-check">${multi ? (isSel ? "☑" : "☐") : isSel ? "●" : "○"}</span>
              <span class="ask-opt-text">
                ${parsed.recommended ? `<span class="ask-rec-badge">推荐</span>` : ""}
                <span>${escapeHtml(parsed.text)}</span>
              </span>
            </button>`;
        })
        .join("");
      return `
        <div class="ask-q-block">
          <div class="ask-q-title">
            ${questions.length > 1 ? `Q${qi + 1}. ` : ""}${escapeHtml(q.question)}
            <span class="ask-q-mode">${multi ? "多选" : "单选"}</span>
          </div>
          <div class="ask-opt-list">${optsHtml}</div>
        </div>`;
    })
    .join("");

  return `
    <div class="ask-card pending" data-ask-card-wrap="${escapeHtml(cardKey)}">
      <div class="ask-card-head">
        <span class="ask-status-pill pending">桌面阻塞中</span>
        <span class="ask-head-summary">ask_question · 需在电脑端点击确认</span>
      </div>
      ${qBlocksHtml}
      <div class="ask-card-actions">
        <button type="button" class="btn-ghost btn-sm" data-ask-action="copy" data-ask-card="${escapeHtml(cardKey)}">复制所选方案</button>
        <button type="button" class="btn-ghost btn-sm" data-ask-action="fill" data-ask-card="${escapeHtml(cardKey)}">填入输入框</button>
      </div>
      <div class="ask-card-note warn">桌面端原生选框正在阻塞，此时手机端发消息会滞留在队列里不会立即生效，请在电脑端点击确认（手机发起或续聊的会话已启用自动拦截，避免再次卡死）。</div>
    </div>`;
}

function buildAskSelectionReplyText(cardKey) {
  const detail = state.activeDetail;
  if (!detail?.items) return "";
  const cid = state.activeConvId || "";
  let targetAq = null;
  for (const it of detail.items) {
    if (it.kind !== "assistant" || !it.ask_questions?.length) continue;
    for (let i = 0; i < it.ask_questions.length; i++) {
      const aq = it.ask_questions[i];
      if (getAskCardKey(cid, aq.step_index || it.step_index, i) === cardKey) {
        targetAq = aq;
        break;
      }
    }
    if (targetAq) break;
  }
  if (!targetAq) return "";
  const selMap = state.askSelections[cardKey] || {};
  const qs = targetAq.questions || [];
  const lines = [];
  qs.forEach((q, qi) => {
    const idxs = Array.isArray(selMap[qi]) ? selMap[qi] : [];
    const chosen = idxs
      .map((oi) => (q.options || [])[oi])
      .filter(Boolean);
    if (!chosen.length) return;
    if (qs.length === 1) {
      lines.push(chosen.length === 1 ? `我选择：${chosen[0]}` : `我选择：\n- ${chosen.join("\n- ")}`);
    } else {
      lines.push(`Q${qi + 1}（${q.question}）：${chosen.join("；")}`);
    }
  });
  return lines.join("\n").trim();
}

function renderMessageItem(item) {
  if (item.kind === "user") {
    const parsed = parseUserMessageAttachments(item.content);
    const attCount = parsed.attachments.length || item.media_count || 0;
    const mediaBadge = attCount > 0 ? ` · ${attCount} 个附件` : "";
    const srcBadge = item.source === "mobile_board" ? " · 手机发送" : "";
    const showBody =
      parsed.body && !(parsed.attachments.length > 0 && parsed.body === "请查看以下附件：");
    const bodyHtml = showBody ? `<div>${escapeHtml(parsed.body)}</div>` : "";
    const attHtml = parsed.attachments.length
      ? `<div class="msg-attachments">${parsed.attachments
          .map((a) =>
            a.isImage
              ? `<img class="msg-attach-img" src="${escapeHtml(a.url)}" alt="${escapeHtml(
                  a.name
                )}" data-lightbox-url="${escapeHtml(a.url)}" data-lightbox-caption="${escapeHtml(
                  `${a.name} (${a.sizeLabel})`
                )}" loading="lazy" />`
              : `<a class="msg-attach-file" href="${escapeHtml(a.url)}" target="_blank" rel="noopener">📄 ${escapeHtml(
                  a.name
                )} (${escapeHtml(a.sizeLabel)})</a>`
          )
          .join("")}</div>`
      : "";
    return `
      <div class="msg-row user">
        <div class="msg-bubble-user">${bodyHtml}${attHtml}</div>
        <div class="msg-meta">${escapeHtml(formatClock(item.created_at))}${srcBadge}${mediaBadge}</div>
      </div>`;
  }

  if (item.kind === "activity") {
    const html = renderActivity(item, { escapeHtml, renderMarkdown, renderCopyButton });
    return `<div class="msg-row assistant process-group" data-has-body="0">${html}</div>`;
  }

  if (item.kind === "assistant") {
    const askBlocks = item.ask_questions || [];
    const askHtml = askBlocks
      .map((aq, aqIdx) => renderAskQuestionCard(item, aq, aqIdx))
      .join("");

    const hasCopyableContent = Boolean(item.content && item.content.trim());
    const bodyHtml = hasCopyableContent
      ? `<div class="markdown-body">${renderMarkdown(item.content)}</div>`
      : askHtml
      ? ""
      : `<div class="msg-meta">(空回复)</div>`;

    const metaParts = [];
    if (item.model) metaParts.push(item.model);
    if (item.context_tokens) {
      const hitStr =
        item.cache_read_tokens > 0
          ? ` (${Math.round((item.cache_read_tokens / item.context_tokens) * 100)}%缓存)`
          : "";
      metaParts.push(`${formatTokens(item.context_tokens)} ctx${hitStr}`);
    }
    if (item.output_tokens) metaParts.push(`${formatTokens(item.output_tokens)} out`);
    if (item.created_at) metaParts.push(formatClock(item.created_at));

    const footerHtml =
      metaParts.length || hasCopyableContent
        ? `<div class="msg-footer">` +
          `<div class="msg-meta">${metaParts.length ? escapeHtml(metaParts.join(" · ")) : ""}</div>` +
          `${
            hasCopyableContent
              ? renderCopyButton(item.content, {
                  label: "复制全文",
                  variant: "ghost",
                  ariaLabel: "复制整条回复",
                })
              : ""
          }` +
          `</div>`
        : "";

    return `
      <div class="msg-row assistant" data-has-body="${hasCopyableContent ? "1" : "0"}">
        <div class="msg-card-assistant">
          ${bodyHtml}
          ${askHtml}
        </div>
        ${footerHtml}
      </div>`;
  }

  if (item.kind === "error") {
    return `<div class="msg-error">✕ ${escapeHtml(item.content)}</div>`;
  }

  if (item.kind === "checkpoint") {
    const label =
      item.subtype === "handoff"
        ? `── 已发起一键接力 (${escapeHtml(formatClock(item.created_at))}) ──`
        : `── 上下文压缩检查点 (${escapeHtml(formatClock(item.created_at))}) ──`;
    return `<div class="msg-checkpoint">${label}</div>`;
  }

  if (item.kind === "system") {
    if (item.event_type) return renderNotice(item, escapeHtml);
    const message = item.content?.match(/^\[Message\] timestamp=[^\n]*? content=(.+)$/m);
    if (message) {
      return `<details class="msg-system"><summary>异步通知 · ${escapeHtml(message[1])}</summary><pre>${escapeHtml(item.content)}</pre></details>`;
    }
    return `
      <details class="msg-system">
        <summary>系统 / 异步通知 (${escapeHtml(formatClock(item.created_at))})</summary>
        <pre>${escapeHtml(item.content)}</pre>
      </details>`;
  }

  return "";
}

function findLastReplyStartTarget(container) {
  const rows = Array.from(container.children);
  if (!rows.length) return null;

  let lastUserIdx = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i].classList.contains("user")) {
      lastUserIdx = i;
      break;
    }
  }

  for (let i = rows.length - 1; i > lastUserIdx; i -= 1) {
    const row = rows[i];
    if (row.classList.contains("assistant") && row.dataset.hasBody === "1") {
      return row;
    }
  }

  for (let i = rows.length - 1; i > lastUserIdx; i -= 1) {
    const row = rows[i];
    if (
      (row.classList.contains("assistant") && row.querySelector(".ask-card")) ||
      row.classList.contains("msg-error")
    ) {
      return row;
    }
  }

  for (let i = rows.length - 1; i > lastUserIdx; i -= 1) {
    if (rows[i].classList.contains("assistant")) {
      return rows[i];
    }
  }

  return null;
}

function computeMessageKey(item, fallbackIdx) {
  if (item.kind === "activity") return `grp:${item.idx ?? item.step_index ?? fallbackIdx}`;
  if (item.idx !== undefined && item.idx !== null) return `${item.kind || ""}:idx:${item.idx}`;
  if (item.seq_start != null) return `${item.kind || ""}:seq:${item.seq_start}`;
  return `${item.kind || ""}:${fallbackIdx}:${item.step_index ?? ""}`;
}

function hashTextSig(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x01000193);
  }
  return `${str.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function _strEdgeSig(s) {
  const str = String(s || "");
  if (str.length <= 128) return `${str.length}:${str}`;
  return `${str.length}:${str.slice(0, 48)}:${str.slice(-64)}`;
}

function _todosSig(todos) {
  if (!todos || !todos.length) return "";
  return todos.map((t) => `${t?.status || ""}:${t?.text || ""}`).join(";");
}

function computeMessageSig(item) {
  const cid = state.activeConvId || "";
  if (item.kind === "activity") {
    const evs = item.events || [];
    const lastEv = evs.length ? evs[evs.length - 1] : null;
    let lastPart = "";
    if (lastEv) {
      if (lastEv.type === "thought" || lastEv.type === "progress") {
        lastPart = `${lastEv.type}:${_strEdgeSig(lastEv.text)}`;
      } else if (lastEv.type === "notice") {
        lastPart = `notice:${lastEv.item?.level || ""}:${_strEdgeSig(lastEv.item?.content)}`;
      } else {
        lastPart = `tool:${lastEv.failed ? 1 : 0}:${lastEv.call?.status || ""}:${lastEv.call?.name || ""}:${_strEdgeSig(lastEv.call?.args)}:${_strEdgeSig(lastEv.result?.content)}:${_strEdgeSig(lastEv.result?.error)}:${lastEv.call?.args_ref || ""}:${lastEv.result?.content_ref || ""}:${lastEv.result?.error_ref || ""}`;
      }
    }
    const raw = `activity|${item.idx ?? ""}|${item.step_index ?? ""}|${item.seq_start ?? ""}|${item.seq_end ?? ""}|${item.active ? 1 : 0}|${item.expanded ? 1 : 0}|${item.calls || 0}|${item.progress || 0}|${item.failures || 0}|${evs.length}|${lastPart}|${_todosSig(item.todos)}`;
    return hashTextSig(raw);
  }
  let askPart = "";
  if (item.ask_questions && item.ask_questions.length) {
    askPart = item.ask_questions
      .map((aq, aqIdx) => {
        const answered = aq?.answered ? 1 : 0;
        const intercepted = aq?.intercepted ? 1 : 0;
        const ans = aq?.answer_text || "";
        if (answered) return `1:${intercepted}:${_strEdgeSig(ans)}`;
        const cardKey = getAskCardKey(cid, aq?.step_index || item.step_index, aqIdx);
        return `0:${JSON.stringify(state.askSelections[cardKey] || null)}`;
      })
      .join("|");
  }
  const tcs = item.tool_calls || [];
  const trs = item.tool_results || [];
  const raw = `${item.kind || ""}|${item.subtype || ""}|${item.event_type || ""}|${item.level || ""}|${item.idx ?? ""}|${item.step_index ?? ""}|${item.seq_start ?? ""}|${item.seq_end ?? ""}|${item.status || ""}|${item.model || ""}|${item.created_at || ""}|${item.media_count || 0}|${_strEdgeSig(item.content)}|${_strEdgeSig(item.thinking)}|${tcs.length}|${trs.length}|${_todosSig(item.todos)}${askPart ? `#${askPart}` : ""}`;
  return hashTextSig(raw);
}

function createMessageElement(item, key, sig) {
  const html = renderMessageItem(item).trim();
  if (!html) return null;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const el = tpl.content.firstElementChild;
  if (!el) return null;
  el.dataset.msgKey = key;
  el._msgSig = sig;
  return el;
}

function copyOpenDetailsState(oldEl, newEl) {
  if (!oldEl) return;
  const previous = new Map(Array.from(oldEl.querySelectorAll("details[data-fold]"), (d) => [d.dataset.fold, d]));
  for (const detail of newEl.querySelectorAll("details[data-fold]")) {
    const old = previous.get(detail.dataset.fold);
    if (!old) continue;
    // Preserve manual toggles within a phase, never carry a live open state into history.
    if (detail.hasAttribute("data-live") !== old.hasAttribute("data-live")) continue;
    detail.open = old.open;
  }
  if (oldEl.matches("details")) newEl.open = oldEl.open;
  if (oldEl._processReader?.open) {
    const reader = oldEl._processReader;
    const previousBody = reader.querySelector(".reader-body");
    const body = processReaderBody(newEl);
    copyOpenDetailsState(previousBody, body);
    const scrollTop = previousBody.scrollTop;
    previousBody.replaceWith(body);
    body.scrollTop = scrollTop;
    newEl._processReader = reader;
  }
}

function renderMessages(items, scrollMode = "none") {
  const container = $("chat-messages");
  const cid = state.activeConvId || "";
  const renderItems = conversationRows(items || [], state.activeDetail?.meta?.status === "running");
  if (!renderItems.length) {
    container.dataset.convId = cid;
    container.innerHTML = `<div class="empty-state">暂无对话记录（可直接在下方发消息唤醒）</div>`;
    return;
  }
  const mode = scrollMode === true ? "bottom" : scrollMode || "none";
  const canPatch =
    container.dataset.convId === cid &&
    container.children.length > 0 &&
    !container.firstElementChild?.classList.contains("empty-state");

  if (!canPatch) {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < renderItems.length; i += 1) {
      const item = renderItems[i];
      const key = computeMessageKey(item, i);
      const sig = computeMessageSig(item);
      const el = createMessageElement(item, key, sig);
      if (el) frag.appendChild(el);
    }
    container.innerHTML = "";
    container.appendChild(frag);
    container.dataset.convId = cid;
  } else {
    const existingByKey = new Map();
    for (const child of Array.from(container.children)) {
      const k = child.dataset?.msgKey;
      if (k) existingByKey.set(k, child);
    }
    let pos = 0;
    for (let i = 0; i < renderItems.length; i += 1) {
      const item = renderItems[i];
      const key = computeMessageKey(item, i);
      const sig = computeMessageSig(item);
      const existing = existingByKey.get(key);
      let node;
      if (existing && existing._msgSig === sig) {
        node = existing;
      } else {
        node = createMessageElement(item, key, sig);
        if (node && existing) copyOpenDetailsState(existing, node);
      }
      if (!node) continue;
      existingByKey.delete(key);
      const curAtPos = container.children[pos];
      if (curAtPos !== node) {
        container.insertBefore(node, curAtPos || null);
      }
      pos += 1;
    }
    while (container.children.length > pos) {
      container.lastElementChild.remove();
    }
  }
  if (mode === "none") return;

  const sc = $("chat-scroll");
  requestAnimationFrame(() => {
    if (mode === "last-reply-start") {
      const target = findLastReplyStartTarget(container);
      if (target) {
        const scRect = sc.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        sc.scrollTop = Math.max(0, sc.scrollTop + (targetRect.top - scRect.top) - 10);
        const nearBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 120;
        $("scroll-bottom-btn").classList.toggle("hidden", nearBottom);
        return;
      }
    }
    sc.scrollTop = sc.scrollHeight;
    $("scroll-bottom-btn").classList.add("hidden");
  });
}

async function loadMoreMessages() {
  if (state.loadingMore || !state.activeDetail?.has_more) return;
  state.loadingMore = true;
  const btn = $("load-more-btn");
  btn.disabled = true;
  btn.textContent = "加载中…";

  const scrollEl = $("chat-scroll");
  const prevHeight = scrollEl.scrollHeight;
  try {
    const cid = state.activeConvId;
    const before = state.activeDetail.start_index;
    const older = await api(
      `/api/conversations/${encodeURIComponent(cid)}?limit=50&before_index=${before}`
    );
    const merged = [...(older.items || []), ...(state.activeDetail.items || [])];
    state.activeDetail.items = merged;
    state.activeDetail.start_index = older.start_index;
    state.activeDetail.has_more = older.has_more;
    renderMessages(merged, false);
    updateLoadMore(state.activeDetail);
    // Keep visual scroll offset steady
    requestAnimationFrame(() => {
      scrollEl.scrollTop += scrollEl.scrollHeight - prevHeight;
    });
  } catch (err) {
    showToast(err.message);
  } finally {
    state.loadingMore = false;
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Actions: Send Message, Create Conversation, Artifacts, Annotations
// ---------------------------------------------------------------------------

function getAttachmentQueue(target) {
  return target === "new" ? state.newAttachments : state.msgAttachments;
}

function clearAttachmentQueue(target, deleteRemote = false) {
  const queue = getAttachmentQueue(target);
  while (queue.length) {
    const item = queue.pop();
    if (item.objectUrl) {
      try {
        URL.revokeObjectURL(item.objectUrl);
      } catch {}
    }
    if (deleteRemote && item.id) {
      fetch(`/api/uploads/${item.id}`, { method: "DELETE" }).catch(() => {});
    }
  }
  renderAttachmentStrip(target);
}

function syncUploadSubmitButtons(target) {
  const queue = getAttachmentQueue(target);
  const uploading = queue.some((x) => x.uploading);
  const btn = $(target === "new" ? "new-submit" : "send-btn");
  if (!btn) return;
  if (uploading) {
    btn.disabled = true;
    btn.textContent = "上传中…";
  } else {
    btn.disabled = false;
    btn.textContent = target === "new" ? "创建并进入围观" : "发送";
  }
}

function renderAttachmentStrip(target) {
  const strip = $(target === "new" ? "new-attachments" : "msg-attachments");
  if (!strip) return;
  const queue = getAttachmentQueue(target);
  if (!queue.length) {
    strip.classList.add("hidden");
    strip.innerHTML = "";
    syncUploadSubmitButtons(target);
    return;
  }
  strip.classList.remove("hidden");
  strip.innerHTML = queue
    .map((item) => {
      const cls = `attach-chip ${item.is_image ? "is-image" : ""} ${item.uploading ? "uploading" : ""}`;
      const previewUrl = item.objectUrl || item.url || "";
      if (item.is_image && previewUrl) {
        return `
          <div class="${cls}" data-attach-target="${target}" data-temp-id="${escapeHtml(item.tempId)}">
            <img class="attach-thumb" src="${escapeHtml(previewUrl)}" alt="${escapeHtml(item.name)}"
              data-lightbox-url="${escapeHtml(previewUrl)}"
              data-lightbox-caption="${escapeHtml(`${item.name} (${formatFileSize(item.size)})`)}" />
            <button type="button" class="attach-remove" data-remove-attach="${target}:${escapeHtml(item.tempId)}" aria-label="移除附件">✕</button>
          </div>`;
      }
      return `
        <div class="${cls}" data-attach-target="${target}" data-temp-id="${escapeHtml(item.tempId)}">
          <div class="attach-file-meta">
            <span class="attach-file-name">${escapeHtml(item.name)}</span>
            <span class="attach-file-size">${item.uploading ? "上传中…" : escapeHtml(formatFileSize(item.size))}</span>
          </div>
          <button type="button" class="attach-remove" data-remove-attach="${target}:${escapeHtml(item.tempId)}" aria-label="移除附件">✕</button>
        </div>`;
    })
    .join("");
  syncUploadSubmitButtons(target);
}

function removeQueuedAttachment(target, tempId) {
  const queue = getAttachmentQueue(target);
  const idx = queue.findIndex((x) => x.tempId === tempId);
  if (idx === -1) return;
  const [removed] = queue.splice(idx, 1);
  if (removed.objectUrl) {
    try {
      URL.revokeObjectURL(removed.objectUrl);
    } catch {}
  }
  if (removed.id) {
    fetch(`/api/uploads/${removed.id}`, { method: "DELETE" }).catch(() => {});
  }
  renderAttachmentStrip(target);
}

const IMAGE_COMPRESS_MIN_BYTES = 150 * 1024;
const IMAGE_COMPRESS_MAX_LONG_NORMAL = 1600;
const IMAGE_COMPRESS_MAX_SHORT_TALL = 1080;
const IMAGE_COMPRESS_MAX_LONG_HARD = 8192;
const IMAGE_COMPRESS_TALL_ASPECT = 1.85;
const IMAGE_COMPRESS_JPEG_QUALITY = 0.78;
const IMAGE_COMPRESS_MAX_RATIO = 0.95;

function shouldCompressImageFile(file) {
  if (!file || file.size < IMAGE_COMPRESS_MIN_BYTES) return false;
  const mime = String(file.type || "").toLowerCase().trim();
  const name = String(file.name || "").toLowerCase().trim();
  if (mime === "image/gif" || mime === "image/svg+xml" || /\.(gif|svg)$/i.test(name)) {
    return false;
  }
  return mime.startsWith("image/") || /\.(png|jpe?g|webp|bmp|heic|heif|avif)$/i.test(name);
}

function computeCompressedImageSize(w, h) {
  const shortSide = Math.min(w, h);
  const longSide = Math.max(w, h);
  const aspect = longSide / shortSide;
  let scale = 1.0;
  if (aspect <= IMAGE_COMPRESS_TALL_ASPECT) {
    if (longSide > IMAGE_COMPRESS_MAX_LONG_NORMAL) {
      scale = IMAGE_COMPRESS_MAX_LONG_NORMAL / longSide;
    }
  } else {
    if (shortSide > IMAGE_COMPRESS_MAX_SHORT_TALL) {
      scale = IMAGE_COMPRESS_MAX_SHORT_TALL / shortSide;
    }
    if (longSide * scale > IMAGE_COMPRESS_MAX_LONG_HARD) {
      scale = IMAGE_COMPRESS_MAX_LONG_HARD / longSide;
    }
  }
  return {
    dstW: Math.max(1, Math.round(w * scale)),
    dstH: Math.max(1, Math.round(h * scale)),
  };
}

function renameImageToJpg(name) {
  const base = String(name || "").trim() || "image.jpg";
  if (/\.jpe?g$/i.test(base)) return base;
  const dot = base.lastIndexOf(".");
  if (dot > 0) return `${base.slice(0, dot)}.jpg`;
  return `${base}.jpg`;
}

async function decodeImageSourceForCompression(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => {
            try {
              bitmap.close();
            } catch {}
          },
        };
      }
      try {
        bitmap.close();
      } catch {}
    } catch {}
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("image decode failed"));
      el.src = objectUrl;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!(w > 0 && h > 0)) throw new Error("invalid image dimensions");
    return {
      source: img,
      width: w,
      height: h,
      cleanup: () => {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {}
      },
    };
  } catch (err) {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {}
    throw err;
  }
}

async function maybeCompressImageForUpload(file) {
  if (!shouldCompressImageFile(file)) return file;
  let decoded = null;
  let canvas = null;
  try {
    decoded = await decodeImageSourceForCompression(file);
    const { dstW, dstH } = computeCompressedImageSize(decoded.width, decoded.height);
    canvas = document.createElement("canvas");
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, dstW, dstH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(decoded.source, 0, 0, dstW, dstH);
    const blob = await new Promise((resolve) => {
      canvas.toBlob((b) => resolve(b), "image/jpeg", IMAGE_COMPRESS_JPEG_QUALITY);
    });
    if (!blob || blob.size <= 0 || blob.size >= file.size * IMAGE_COMPRESS_MAX_RATIO) {
      return file;
    }
    const nextName = renameImageToJpg(file.name);
    return new File([blob], nextName, {
      type: "image/jpeg",
      lastModified: file.lastModified || Date.now(),
    });
  } catch {
    return file;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    if (decoded && decoded.cleanup) decoded.cleanup();
  }
}

async function uploadFilesToTarget(fileList, target) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  const queue = getAttachmentQueue(target);
  const scope = target === "msg" && state.activeConvId ? state.activeConvId : "drafts";

  for (const file of files) {
    if (queue.length >= 12) {
      showToast("单次最多附带 12 个文件", 2800);
      break;
    }
    if (file.size <= 0) {
      showToast(`跳过空文件：${file.name || "未命名"}`, 2600);
      continue;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      showToast(`文件超过 25 MB 上限：${file.name}`, 3200);
      continue;
    }

    const isImg =
      (file.type || "").startsWith("image/") ||
      /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i.test(file.name || "");
    const tempId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const entry = {
      tempId,
      name: file.name || (isImg ? "image.png" : "file"),
      size: file.size,
      is_image: isImg,
      uploading: true,
      objectUrl: isImg ? URL.createObjectURL(file) : "",
      id: "",
      url: "",
      path: "",
      mime: file.type || "application/octet-stream",
    };
    queue.push(entry);
    renderAttachmentStrip(target);

    try {
      const uploadFile = isImg ? await maybeCompressImageForUpload(file) : file;
      if (uploadFile !== file) {
        entry.name = uploadFile.name || entry.name;
        entry.size = uploadFile.size;
        entry.mime = uploadFile.type || "image/jpeg";
      }
      const resp = await fetch(`/api/uploads?conversation_id=${encodeURIComponent(scope)}`, {
        method: "POST",
        headers: {
          "Content-Type": uploadFile.type || entry.mime || "application/octet-stream",
          "X-Filename": encodeURIComponent(entry.name),
        },
        body: uploadFile,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.attachment) {
        throw new Error(data.error || `上传失败 (${resp.status})`);
      }
      const stillInQueue = queue.includes(entry);
      if (!stillInQueue) {
        // User removed the chip while uploading; delete remote orphan
        fetch(`/api/uploads/${data.attachment.id}`, { method: "DELETE" }).catch(() => {});
        continue;
      }
      Object.assign(entry, data.attachment, { uploading: false });
      renderAttachmentStrip(target);
    } catch (err) {
      const idx = queue.indexOf(entry);
      if (idx !== -1) queue.splice(idx, 1);
      if (entry.objectUrl) {
        try {
          URL.revokeObjectURL(entry.objectUrl);
        } catch {}
      }
      renderAttachmentStrip(target);
      showToast(err.message || "上传失败", 3400);
    }
  }
}

async function handleSendMessage(ev) {
  ev.preventDefault();
  const cid = state.activeConvId;
  const input = $("msg-input");
  const content = input.value.trim();
  const readyAtts = state.msgAttachments.filter((a) => !a.uploading && a.id);
  if (state.msgAttachments.some((a) => a.uploading)) {
    showToast("附件正在上传，请稍候", 2000);
    return;
  }
  if (!cid || (!content && !readyAtts.length)) return;
  if (state.activeDetail?.meta?.waiting_input) {
    const proceed = window.confirm(
      "当前会话正阻塞在桌面端 ask_question 选框中。\n\n现在发出的消息会滞留在队列里，直到你在电脑端点击确认后才会被消费。\n\n确认仍要排队发送吗？"
    );
    if (!proceed) return;
  }

  const btn = $("send-btn");
  btn.disabled = true;
  btn.textContent = "发送中";
  // Start native watch service immediately while Activity is still guaranteed in foreground
  syncNativeWatchState(true);
  try {
    const res = await api(`/api/conversations/${encodeURIComponent(cid)}/messages`, {
      method: "POST",
      body: JSON.stringify({
        content,
        attachments: readyAtts.map((a) => ({ id: a.id, name: a.name })),
      }),
    });
    input.value = "";
    autoResizeTextarea(input);
    clearAttachmentQueue("msg", false);
    patchLocalConversation(cid, {
      status: "running",
      status_detail: "running",
      unread: false,
    });
    if (state.activeDetail?.meta) {
      state.activeDetail.meta.status = "running";
      state.activeDetail.meta.status_detail = "running";
      state.activeDetail.meta.stop_pending = false;
      state.activeDetail.meta.unread = false;
      renderDetailHeader(state.activeDetail);
    }
    showToast(`已送达桌面端 (${res.duration_ms || 0}ms)`);
    syncNativeWatchState(true);
    setTimeout(() => refreshActiveConversation(), 800);
    setTimeout(() => refreshActiveConversation(), 2500);
  } catch (err) {
    showToast(err.message, 4000);
  } finally {
    btn.disabled = false;
    btn.textContent = "发送";
  }
}

async function handleStopConversation() {
  const cid = state.activeConvId;
  const meta = state.activeDetail?.meta;
  if (!cid || !meta || meta.status !== "running" || meta.stop_pending) return;
  if (state.stoppingConvId === cid) return;

  const ok = window.confirm(
    "确认急停当前会话？\n\n将在当前步骤结束后立即终止 Agent 循环（正在执行中的单条命令需等其结束）。"
  );
  if (!ok) return;

  state.stoppingConvId = cid;
  if (state.activeDetail) renderDetailHeader(state.activeDetail);
  try {
    const res = await api(`/api/conversations/${encodeURIComponent(cid)}/stop`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    if (state.activeDetail?.meta && state.activeDetail.meta.id === cid) {
      if (res.already_idle) {
        state.activeDetail.meta.status = "idle";
        state.activeDetail.meta.stop_pending = false;
      } else {
        state.activeDetail.meta.stop_pending = true;
      }
      renderDetailHeader(state.activeDetail);
    }
    if (res.already_idle) {
      showToast("会话已结束运行");
    } else {
      const subHint = res.stopped_subagents > 0 ? `（含 ${res.stopped_subagents} 个运行中子代理）` : "";
      showToast(`已下发急停${subHint}，等待当前步结束刹停`, 3000);
    }
    setTimeout(() => refreshActiveConversation(), 1200);
    setTimeout(() => refreshActiveConversation(), 3200);
  } catch (err) {
    showToast(err.message || "急停请求失败", 3500);
  } finally {
    state.stoppingConvId = "";
    if (state.activeDetail) renderDetailHeader(state.activeDetail);
  }
}

function syncEffortOptions(family, preferredEffort = "", targetSelectId = "new-model-effort") {
  const cfg = MODEL_CATALOG[family] || MODEL_CATALOG["default"];
  const effortSel = $(targetSelectId);
  effortSel.innerHTML = cfg.efforts
    .map((e) => `<option value="${escapeHtml(e.value)}">${escapeHtml(e.label)}</option>`)
    .join("");
  const valid = cfg.efforts.some((e) => e.value === preferredEffort);
  effortSel.value = valid ? preferredEffort : cfg.defaultEffort;
  effortSel.disabled = family === "default";
}

function resolveSelectedModelId(family, effort) {
  if (!family || family === "default") return "";
  const cfg = MODEL_CATALOG[family];
  const eff = effort || cfg?.defaultEffort || "";
  return eff ? `${family}-${eff}` : family;
}

function parseCatalogModel(modelId) {
  const m = String(modelId || "").toLowerCase();
  for (const fam of Object.keys(MODEL_CATALOG)) {
    if (m.startsWith(`${fam}-`)) {
      const eff = m.slice(fam.length + 1);
      if (MODEL_CATALOG[fam].efforts.some((e) => e.value === eff)) {
        return { family: fam, effort: eff };
      }
      return { family: fam, effort: MODEL_CATALOG[fam].defaultEffort };
    }
  }
  return { family: "default", effort: "" };
}

function suggestHandoffTitle(oldTitle) {
  const t = String(oldTitle || "会话").trim();
  const m = t.match(/^(.*?)\s*·\s*接力(?:\s*(\d+))?$/);
  if (m) {
    const base = (m[1] || "会话").trim();
    const n = Number(m[2] || "1") + 1;
    return `${base} · 接力 ${n}`;
  }
  return `${t} · 接力`;
}

function openHandoffModal() {
  const detail = state.activeDetail;
  if (!detail?.meta) return;
  if (detail.meta.status === "running") {
    showToast("当前会话仍在运行，结束后再接力", 3000);
    return;
  }
  $("ctx-modal").classList.add("hidden");
  $("action-modal").classList.add("hidden");

  const m = detail.meta;
  const cs = detail.context_stats || {};
  const ctxLine =
    cs.context_tokens && cs.context_limit
      ? `${formatTokens(cs.context_tokens)} / ${formatTokens(cs.context_limit)} (${Math.round(
          (cs.context_tokens / cs.context_limit) * 100
        )}%)`
      : cs.context_tokens
      ? `${formatTokens(cs.context_tokens)} tokens`
      : "—";
  $("handoff-source-info").innerHTML = `
    <div><strong>原会话</strong>：${escapeHtml(m.title)}</div>
    <div><strong>继承项目</strong>：${escapeHtml(m.project_name)} · <strong>当前上下文</strong>：${escapeHtml(ctxLine)}</div>
  `;

  const parsed = parseCatalogModel(cs.model);
  $("handoff-model-family").value = parsed.family;
  syncEffortOptions(parsed.family, parsed.effort, "handoff-model-effort");

  $("handoff-title").value = suggestHandoffTitle(m.title);
  const handoffPrompt = $("handoff-next-prompt");
  handoffPrompt.value = "";
  handoffPrompt.style.height = "";
  $("handoff-archive-old").checked = false;
  $("handoff-error").classList.add("hidden");
  $("handoff-modal").classList.remove("hidden");
  const handoffBody = $("handoff-form").querySelector(".sheet-body");
  if (handoffBody) handoffBody.scrollTop = 0;
}

async function handleStartHandoff(ev) {
  ev.preventDefault();
  const cid = state.activeConvId;
  if (!cid) return;
  const btn = $("handoff-submit");
  const errEl = $("handoff-error");
  errEl.classList.add("hidden");
  btn.disabled = true;
  btn.textContent = "启动接力中…";

  const family = $("handoff-model-family").value || "default";
  const effort = $("handoff-model-effort").value || "";
  const modelId = resolveSelectedModelId(family, effort);

  syncNativeWatchState(true);
  try {
    const res = await api(`/api/conversations/${encodeURIComponent(cid)}/handoff`, {
      method: "POST",
      body: JSON.stringify({
        model: modelId,
        title: $("handoff-title").value.trim(),
        next_prompt: $("handoff-next-prompt").value.trim(),
        archive_old: $("handoff-archive-old").checked,
      }),
    });
    $("handoff-modal").classList.add("hidden");
    if (res.job) {
      state.handoffAutoJumpJobId = res.job.id;
      renderHandoffBanner(res.job);
    }
    showToast("已启动一键接力，桌面端后台自动执行中");
    syncNativeWatchState(true);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "开始一键接力";
  }
}

function openNewModal(prefill = null) {
  const safePrefill = prefill && !(prefill instanceof Event) ? prefill : null;
  const sel = $("new-project");
  const opts = state.projects.length
    ? state.projects
    : [{ id: "outside-of-project", name: "默认工作区" }];
  sel.innerHTML = opts
    .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
    .join("");
  if (state.filterProject && opts.some((p) => p.id === state.filterProject)) {
    sel.value = state.filterProject;
  }

  const savedFamily = localStorage.getItem("agy_board_model_family") || "gemini-4-neon";
  const family = MODEL_CATALOG[savedFamily] ? savedFamily : "gemini-4-neon";
  const savedEffort =
    localStorage.getItem("agy_board_model_effort") || MODEL_CATALOG[family].defaultEffort;
  $("new-model-family").value = family;
  syncEffortOptions(family, savedEffort);

  $("new-title").value = "";
  const newPrompt = $("new-prompt");
  newPrompt.value = safePrefill?.text ? String(safePrefill.text) : "";
  newPrompt.style.height = "";
  clearAttachmentQueue("new", true);
  if (safePrefill?.attachments?.length) {
    enqueueUploadedAttachments("new", safePrefill.attachments);
  }
  $("new-error").classList.add("hidden");
  $("new-modal").classList.remove("hidden");
  const newBody = $("new-conv-form").querySelector(".sheet-body");
  if (newBody) newBody.scrollTop = 0;
  newPrompt.focus();
}

function enqueueUploadedAttachments(target, rawAttachments) {
  const queue = getAttachmentQueue(target);
  for (const att of rawAttachments || []) {
    if (!att || !att.id || queue.length >= 12) continue;
    queue.push({
      tempId: `sh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: att.name || att.stored_name || "file",
      size: Number(att.size || 0),
      is_image: Boolean(att.is_image),
      uploading: false,
      objectUrl: "",
      id: att.id,
      url: att.url || "",
      path: att.path || "",
      mime: att.mime || "application/octet-stream",
    });
  }
  renderAttachmentStrip(target);
}

function closeShareModal(deleteOrphans = false) {
  const pending = state.pendingShare;
  state.pendingShare = null;
  $("share-modal")?.classList.add("hidden");
  if (deleteOrphans && pending?.attachments?.length) {
    for (const att of pending.attachments) {
      if (att?.id) {
        fetch(`/api/uploads/${att.id}`, { method: "DELETE" }).catch(() => {});
      }
    }
  }
}

async function openShareModal(payload) {
  if (!payload) return;
  if (state.pendingShare) {
    closeShareModal(true);
  }
  const text = String(payload.text || "").trim();
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];
  const errors = Array.isArray(payload.errors) ? payload.errors : [];
  if (errors.length) {
    showToast(errors[0], 3500);
  }
  if (!text && !attachments.length) return;

  state.pendingShare = { text, attachments };
  if (!state.listLoaded) {
    try {
      await loadConversations(true);
    } catch {}
  }

  const body = $("share-modal-body");
  const textHtml = text
    ? `<div class="share-preview-text">${escapeHtml(text.slice(0, 600))}${text.length > 600 ? "…" : ""}</div>`
    : "";
  const attHtml = attachments.length
    ? `<div class="share-preview-atts">${attachments
        .map((a) =>
          a.is_image && a.url
            ? `<div class="share-att-chip"><img src="${escapeHtml(a.url)}" alt="${escapeHtml(a.name)}" /><span>${escapeHtml(a.name)}</span></div>`
            : `<div class="share-att-chip"><span>📄 ${escapeHtml(a.name)} (${escapeHtml(formatFileSize(a.size || 0))})</span></div>`
        )
        .join("")}</div>`
    : "";

  const curMeta = state.activeDetail?.meta;
  const canUseCurrent = Boolean(state.activeConvId && curMeta && !curMeta.parent_conversation_id);
  const currentBtn = canUseCurrent
    ? `<button type="button" class="btn-primary btn-block" data-share-target="current">放入当前会话：${escapeHtml(
        (curMeta.title || "").slice(0, 24)
      )}</button>`
    : "";

  const recentConvs = (state.allConversations || [])
    .filter((c) => c.id !== state.activeConvId && !c.archived)
    .slice(0, 6);
  const recentHtml = recentConvs.length
    ? `
      <div class="share-section-label">或选择最近会话</div>
      <div class="share-conv-list">
        ${recentConvs
          .map(
            (c) => `
            <button type="button" class="share-conv-item" data-share-cid="${escapeHtml(c.id)}">
              <span class="share-conv-title">${escapeHtml(c.title)}</span>
              <span class="share-conv-meta">${escapeHtml(c.project_name)}</span>
            </button>`
          )
          .join("")}
      </div>`
    : "";

  body.innerHTML = `
    ${textHtml}
    ${attHtml}
    <div class="share-primary-actions">
      ${currentBtn}
      <button type="button" class="${canUseCurrent ? "btn-ghost" : "btn-primary"} btn-block" data-share-target="new">+ 新建会话（带入以上内容）</button>
    </div>
    ${recentHtml}
  `;
  $("share-modal").classList.remove("hidden");
}

async function applyShareToConversation(cid) {
  const pending = state.pendingShare;
  if (!pending || !cid) return;
  closeShareModal(false);
  if (state.activeConvId !== cid) {
    location.hash = `#/c/${cid}`;
    // Wait briefly for route switch & openDetail to settle
    await new Promise((r) => setTimeout(r, 260));
  }
  if (state.activeConvId === cid) {
    state.subagentComposerUnlocked[cid] = true;
    $("detail-view").classList.remove("reading");
    if (state.activeDetail) renderDetailHeader(state.activeDetail);
  }
  const input = $("msg-input");
  if (pending.text && input) {
    input.value = input.value.trim() ? `${input.value.trim()}\n${pending.text}` : pending.text;
    autoResizeTextarea(input);
  }
  if (pending.attachments?.length) {
    enqueueUploadedAttachments("msg", pending.attachments);
  }
  input?.focus();
  showToast("已带入会话输入框，确认后发送", 2200);
}

function applyShareToNewConversation() {
  const pending = state.pendingShare;
  if (!pending) return;
  closeShareModal(false);
  openNewModal(pending);
}

async function handleCreateConversation(ev) {
  ev.preventDefault();
  const prompt = $("new-prompt").value.trim();
  const readyAtts = state.newAttachments.filter((a) => !a.uploading && a.id);
  if (state.newAttachments.some((a) => a.uploading)) {
    showToast("附件正在上传，请稍候", 2000);
    return;
  }
  if (!prompt && !readyAtts.length) {
    const errEl = $("new-error");
    errEl.textContent = "请输入初始指令或添加至少一个图片/文件";
    errEl.classList.remove("hidden");
    return;
  }
  const btn = $("new-submit");
  const errEl = $("new-error");
  errEl.classList.add("hidden");
  btn.disabled = true;
  btn.textContent = "创建中…";

  const family = $("new-model-family").value || "default";
  const effort = $("new-model-effort").value || "";
  const modelId = resolveSelectedModelId(family, effort);
  localStorage.setItem("agy_board_model_family", family);
  localStorage.setItem("agy_board_model_effort", effort);

  syncNativeWatchState(true);
  try {
    const res = await api("/api/conversations", {
      method: "POST",
      body: JSON.stringify({
        project_id: $("new-project").value,
        model: modelId,
        title: $("new-title").value.trim(),
        prompt,
        attachments: readyAtts.map((a) => ({ id: a.id, name: a.name })),
      }),
    });
    clearAttachmentQueue("new", false);
    $("new-modal").classList.add("hidden");
    showToast(modelId ? `已创建会话（${modelId}）` : "已创建会话（默认模型）");
    syncNativeWatchState(true);
    if (res.conversation_id) {
      location.hash = `#/c/${res.conversation_id}`;
    } else {
      loadConversations(false);
    }
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "创建并进入围观";
  }
}

async function openArtifactsModal() {
  const arts = state.activeDetail?.artifacts || [];
  if (!arts.length) return;
  const tabs = $("artifacts-tabs");
  tabs.innerHTML = arts
    .map(
      (a, idx) =>
        `<button type="button" class="pill ${idx === 0 ? "active" : ""}" data-art="${escapeHtml(
          a.name
        )}">${escapeHtml(a.name)}</button>`
    )
    .join("");
  $("artifacts-modal").classList.remove("hidden");
  await loadArtifact(arts[0].name);
}

async function loadArtifact(name) {
  const cid = state.activeConvId;
  $("artifact-content").innerHTML = `<div class="empty-state">加载文档中…</div>`;
  try {
    const data = await api(
      `/api/conversations/${encodeURIComponent(cid)}/artifacts/${encodeURIComponent(name)}`
    );
    $("artifact-content").innerHTML = renderMarkdown(data.content || "");
  } catch (err) {
    $("artifact-content").innerHTML = `<div class="msg-error">${escapeHtml(err.message)}</div>`;
  }
}

async function updateActiveAnnotations(patch, okMsg) {
  const cid = state.activeConvId;
  if (!cid) return;
  try {
    await api(`/api/conversations/${encodeURIComponent(cid)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    $("action-modal").classList.add("hidden");
    showToast(okMsg);
    refreshActiveConversation();
  } catch (err) {
    showToast(err.message, 3500);
  }
}

function autoResizeTextarea(el, maxHeight = 200) {
  if (!el.value) {
    el.style.height = "";
    return;
  }
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
}

function ensureSheetFieldVisible(el) {
  const body = el?.closest(".sheet-body");
  if (!body) return;
  const bodyRect = body.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const topPad = 32;
  const bottomPad = 12;
  if (elRect.bottom > bodyRect.bottom - bottomPad) {
    body.scrollTop += elRect.bottom - bodyRect.bottom + bottomPad;
  } else if (elRect.top < bodyRect.top + topPad) {
    body.scrollTop -= bodyRect.top + topPad - elRect.top;
  }
}

function bindSheetTextarea(textareaId, formId) {
  const el = $(textareaId);
  if (!el) return;
  el.addEventListener("input", () => {
    autoResizeTextarea(el, 320);
    ensureSheetFieldVisible(el);
  });
  el.addEventListener("focus", () => {
    requestAnimationFrame(() => ensureSheetFieldVisible(el));
    setTimeout(() => ensureSheetFieldVisible(el), 120);
    setTimeout(() => ensureSheetFieldVisible(el), 300);
  });
  el.addEventListener("keydown", (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
      ev.preventDefault();
      $(formId)?.requestSubmit();
    }
  });
}

// ---------------------------------------------------------------------------
// Bootstrap & Event Listeners
// ---------------------------------------------------------------------------

function openReader(title, body) {
  const dialog = document.createElement("dialog");
  dialog.className = "board-reader";
  dialog.setAttribute("aria-label", title);
  dialog.innerHTML = '<header class="sheet-header"><h3></h3><button type="button" class="link-btn">关闭</button></header>';
  dialog.querySelector("h3").textContent = title;
  dialog.querySelector("button").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    dialog.replaceChildren();
    dialog.remove();
  }, { once: true });
  body.classList.add("reader-body");
  dialog.append(body);
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

function processReaderBody(process) {
  const body = process.querySelector(".activity-body").cloneNode(true);
  body.classList.add("reader-body");
  body.querySelectorAll(".work-run").forEach((run) => {
    run.open = true;
  });
  return body;
}

function expandReader(button) {
  if (button.dataset.reader === "table") {
    const body = document.createElement("div");
    body.className = "markdown-body";
    const table = button.closest(".md-table-block").cloneNode(true);
    table.querySelector("[data-reader]").remove();
    body.append(table);
    openReader("表格", body);
    return;
  }
  const process = button.closest(".process-group");
  if (!process || !process.querySelector(".activity-body")) return;
  process._processReader = openReader("执行过程", processReaderBody(process));
}

async function readToolText(button) {
  const cid = state.activeConvId;
  if (!cid) return;
  const query = new URLSearchParams({ ref: button.dataset.toolRef || "" });
  const body = document.createElement("div");
  body.className = "tool-block";
  body.textContent = "正在读取原始记录…";
  openReader("工具详情", body);
  try {
    const data = await api("/api/conversations/" + encodeURIComponent(cid) + "/tool-text?" + query.toString());
    if (!body.isConnected) return;
    const label = data.truncated ? "复制现有内容" : "复制全文";
    body.innerHTML = '<div class="tool-block-title"><span></span><button type="button" class="copy-btn"></button></div><pre></pre>';
    body.querySelector("span").textContent = data.truncated ? "原始记录已截断" : "完整内容";
    const copy = body.querySelector("button");
    copy.dataset.copyLabel = copy.textContent = label;
    body.querySelector("pre").textContent = data.text;
  } catch (err) {
    body.textContent = "无法读取原始记录，" + err.message;
  }
}

function bindEvents() {
  $("list-menu-btn")?.addEventListener("click", openListMenuModal);
  $("list-act-theme")?.addEventListener("click", () => {
    toggleTheme();
    $("list-menu-modal")?.classList.add("hidden");
  });
  $("list-act-refresh")?.addEventListener("click", () => {
    $("list-menu-modal")?.classList.add("hidden");
    loadConversations(false);
    showToast("已刷新", 1200);
  });
  $("list-act-search")?.addEventListener("click", () => {
    $("list-menu-modal")?.classList.add("hidden");
    const row = $("search-row");
    const isOpen = !row.classList.contains("hidden");
    if (isOpen || state.searchQuery) {
      row.classList.add("hidden");
      if (state.searchQuery) {
        $("search-input").value = "";
        state.searchQuery = "";
        loadConversations(false);
      }
    } else {
      row.classList.remove("hidden");
      $("search-input").focus();
    }
    syncListMenuIndicator();
  });
  $("quota-btn")?.addEventListener("click", openQuotaModal);
  $("quota-modal-body")?.addEventListener("click", (ev) => {
    if (ev.target.closest("#quota-refresh-btn")) {
      refreshQuotaManual();
    }
  });
  $("open-new-btn").addEventListener("click", openNewModal);
  $("mark-all-read-btn").addEventListener("click", async () => {
    try {
      await api("/api/conversations/mark-all-read", { method: "POST", body: "{}" });
      if (state.filterStatus === "unread") state.filterStatus = "";
      showToast("已全部标为已读");
      loadConversations(false);
    } catch (err) {
      showToast(err.message);
    }
  });
  const LIST_STATUS_ORDER = ["", "running", "unread"];
  function setStatusFilter(nextStatus, { scrollTop = false } = {}) {
    const normalized = LIST_STATUS_ORDER.includes(nextStatus) ? nextStatus : "";
    if (state.filterStatus === normalized) return false;
    state.filterStatus = normalized;
    if (state.listLoaded && !state.searchQuery) {
      applyLocalFiltersAndRender();
    } else {
      loadConversations(false);
    }
    if (scrollTop) {
      const listEl = $("conv-list");
      if (listEl) listEl.scrollTop = 0;
    }
    return true;
  }

  $("status-tabs").addEventListener("click", (ev) => {
    const btn = ev.target.closest(".seg-btn");
    if (!btn) return;
    setStatusFilter(btn.dataset.status || "");
  });

  // Horizontal swipe on conversation list to switch 全部 / 运行中 / 未读
  let lastSwipeSwitchTs = 0;
  (() => {
    const listEl = $("conv-list");
    if (!listEl) return;
    let tracking = false;
    let decided = ""; // "" | "h" | "v"
    let startX = 0;
    let startY = 0;
    let lastDx = 0;
    let lastDy = 0;
    let startTs = 0;
    let resetTimer = null;

    const resetTransform = () => {
      listEl.classList.add("swipe-reset");
      listEl.style.transform = "";
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => listEl.classList.remove("swipe-reset"), 200);
    };

    listEl.addEventListener(
      "touchstart",
      (ev) => {
        if (ev.touches.length !== 1) {
          tracking = false;
          return;
        }
        const t = ev.touches[0];
        const vw = window.innerWidth || document.documentElement.clientWidth || 0;
        // Leave left/right system gesture edges untouched (Android back swipe)
        if (t.clientX <= 28 || (vw > 0 && t.clientX >= vw - 24)) {
          tracking = false;
          return;
        }
        tracking = true;
        decided = "";
        startX = t.clientX;
        startY = t.clientY;
        lastDx = 0;
        lastDy = 0;
        startTs = Date.now();
        listEl.classList.remove("swipe-reset");
      },
      { passive: true }
    );

    listEl.addEventListener(
      "touchmove",
      (ev) => {
        if (!tracking || ev.touches.length !== 1) return;
        const t = ev.touches[0];
        const dx = t.clientX - startX;
        const dy = t.clientY - startY;
        lastDx = dx;
        lastDy = dy;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);

        if (!decided) {
          if (absY > 14 && absY >= absX) {
            decided = "v";
            return;
          }
          if (absX > 18 && absX > absY * 1.3) {
            decided = "h";
          } else {
            return;
          }
        }
        if (decided !== "h") return;

        const idx = LIST_STATUS_ORDER.indexOf(state.filterStatus);
        const atEdge = (dx > 0 && idx <= 0) || (dx < 0 && idx >= LIST_STATUS_ORDER.length - 1);
        const factor = atEdge ? 0.08 : 0.18;
        const shift = Math.max(-28, Math.min(28, dx * factor));
        listEl.style.transform = `translate3d(${shift.toFixed(1)}px, 0, 0)`;
      },
      { passive: true }
    );

    const finishSwipe = (commit) => {
      if (!tracking) return;
      tracking = false;
      const wasH = decided === "h";
      const dx = lastDx;
      const dy = lastDy;
      const dt = Date.now() - startTs;
      decided = "";
      if (listEl.style.transform) resetTransform();
      if (!commit || !wasH) return;
      if (dt > 700) return;
      if (Math.abs(dx) < 56 || Math.abs(dx) <= Math.abs(dy) * 1.4) return;

      const curIdx = Math.max(0, LIST_STATUS_ORDER.indexOf(state.filterStatus));
      const nextIdx = dx < 0 ? curIdx + 1 : curIdx - 1;
      if (nextIdx < 0 || nextIdx >= LIST_STATUS_ORDER.length) return;
      if (setStatusFilter(LIST_STATUS_ORDER[nextIdx], { scrollTop: true })) {
        lastSwipeSwitchTs = Date.now();
        try {
          if (typeof navigator.vibrate === "function") navigator.vibrate(10);
        } catch {}
      }
    };

    listEl.addEventListener("touchend", () => finishSwipe(true), { passive: true });
    listEl.addEventListener("touchcancel", () => finishSwipe(false), { passive: true });
  })();

  $("stop-conv-btn")?.addEventListener("click", handleStopConversation);
  $("project-picker-btn").addEventListener("click", openProjectModal);
  $("project-grid").addEventListener("click", (ev) => {
    const opt = ev.target.closest(".project-opt");
    if (!opt) return;
    state.filterProject = opt.dataset.pid || "";
    $("project-modal").classList.add("hidden");
    if (state.listLoaded && !state.searchQuery) {
      applyLocalFiltersAndRender();
    } else {
      loadConversations(false);
    }
  });
  $("new-model-family").addEventListener("change", (ev) => {
    syncEffortOptions(ev.target.value, $("new-model-effort").value, "new-model-effort");
  });
  $("new-conv-form").addEventListener("submit", handleCreateConversation);
  bindSheetTextarea("new-prompt", "new-conv-form");
  $("handoff-model-family").addEventListener("change", (ev) => {
    syncEffortOptions(ev.target.value, $("handoff-model-effort").value, "handoff-model-effort");
  });
  $("handoff-form").addEventListener("submit", handleStartHandoff);
  bindSheetTextarea("handoff-next-prompt", "handoff-form");
  $("ctx-pill").addEventListener("click", openContextModal);
  $("act-handoff").addEventListener("click", openHandoffModal);
  $("ctx-modal-body").addEventListener("click", (ev) => {
    if (ev.target.closest("#ctx-start-handoff-btn")) {
      openHandoffModal();
      return;
    }
    if (
      ev.target.closest("#ctx-usage-refresh-btn") ||
      ev.target.closest("#ctx-usage-retry-btn")
    ) {
      if (state.activeConvId) {
        fetchConversationUsage(state.activeConvId, { force: true });
      }
      return;
    }
    if (ev.target.closest("#ctx-subagents-toggle")) {
      state.usageSubagentsExpanded = !state.usageSubagentsExpanded;
      renderContextModalBody(state.activeDetail?.context_stats);
      return;
    }
    const jump = ev.target.closest("[data-jump-cid]");
    if (jump && jump.dataset.jumpCid) {
      $("ctx-modal").classList.add("hidden");
      location.hash = `#/c/${jump.dataset.jumpCid}`;
    }
  });
  $("handoff-banner").addEventListener("click", (ev) => {
    const jump = ev.target.closest("[data-jump-cid]");
    if (jump) {
      location.hash = `#/c/${jump.dataset.jumpCid}`;
      return;
    }
    if (ev.target.closest("#dismiss-handoff-btn")) {
      $("handoff-banner").classList.add("hidden");
    }
  });

  $("search-input").addEventListener("input", (ev) => {
    const val = ev.target.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      state.searchQuery = val.trim();
      loadConversations(false);
    }, 220);
  });

  $("clear-search-btn").addEventListener("click", () => {
    const inp = $("search-input");
    if (inp.value) {
      inp.value = "";
      state.searchQuery = "";
      loadConversations(false);
      inp.focus();
    } else {
      $("search-row").classList.add("hidden");
      syncListMenuIndicator();
    }
  });

  $("conv-list").addEventListener("click", (ev) => {
    if (Date.now() - lastSwipeSwitchTs < 280) return;
    const card = ev.target.closest(".conv-card");
    if (!card) return;
    const cid = card.dataset.cid;
    const conv =
      state.conversations.find((c) => c.id === cid) ||
      state.allConversations.find((c) => c.id === cid);
    const isUnreadEntry = Boolean(
      card.classList.contains("unread") ||
        (conv && conv.status !== "running" && conv.unread)
    );
    state.pendingOpenScrollMode = isUnreadEntry
      ? { cid, mode: "last-reply-start" }
      : null;
    location.hash = `#/c/${cid}`;
  });

  $("back-btn").addEventListener("click", () => {
    location.hash = "";
  });

  $("show-agents").addEventListener("click", () => {
    $("detail-view").classList.remove("agents-folded");
    if (state.activeDetail) renderDetailHeader(state.activeDetail);
  });

  $("subagent-strip").addEventListener("click", (ev) => {
    if (ev.target.closest("[data-fold-agents]")) {
      $("detail-view").classList.add("agents-folded");
      state.subagentPanelOpen = false;
      if (state.activeDetail) renderDetailHeader(state.activeDetail);
      return;
    }
    const toggleBtn = ev.target.closest("[data-toggle-sa-panel]");
    if (toggleBtn) {
      state.subagentPanelOpen = !state.subagentPanelOpen;
      if (state.activeDetail) {
        renderDetailHeader(state.activeDetail);
      }
      return;
    }
    const btn = ev.target.closest("[data-jump-cid]");
    if (!btn) return;
    location.hash = `#/c/${btn.dataset.jumpCid}`;
  });

  $("subagent-panel")?.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-jump-cid]");
    if (!btn) return;
    location.hash = `#/c/${btn.dataset.jumpCid}`;
  });

  $("subagent-unlock-btn")?.addEventListener("click", () => {
    if (!state.activeConvId) return;
    state.subagentComposerUnlocked[state.activeConvId] = true;
    if (state.activeDetail) {
      renderDetailHeader(state.activeDetail);
    }
    $("msg-input")?.focus();
  });

  $("load-more-btn").addEventListener("click", loadMoreMessages);
  $("artifacts-btn").addEventListener("click", openArtifactsModal);

  $("artifacts-tabs").addEventListener("click", (ev) => {
    const btn = ev.target.closest(".pill");
    if (!btn) return;
    $("artifacts-tabs").querySelectorAll(".pill").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    loadArtifact(btn.dataset.art);
  });

  $("conv-menu-btn").addEventListener("click", () => {
    const m = state.activeDetail?.meta;
    if (!m) return;
    const watchBtn = $("act-watch");
    if (watchBtn) {
      watchBtn.textContent = m.watched ? "取消关注提醒" : "关注完成提醒";
    }
    $("act-pin").textContent = m.pinned ? "取消置顶" : "置顶会话";
    $("act-archive").textContent = m.archived ? "取消归档" : "归档会话";
    const notifBtn = $("act-notif-perm");
    const appSt = getNativeAppStatus();
    if (notifBtn) {
      const showPerm = Boolean(
        appSt && appSt.notifGranted === false && typeof window.AndroidBridge?.requestNotificationPermission === "function"
      );
      notifBtn.classList.toggle("hidden", !showPerm);
    }
    $("action-modal").classList.remove("hidden");
  });

  $("act-notif-perm")?.addEventListener("click", () => {
    $("action-modal").classList.add("hidden");
    window.AndroidBridge?.requestNotificationPermission?.();
  });

  $("act-watch")?.addEventListener("click", async () => {
    const cid = state.activeConvId;
    const m = state.activeDetail?.meta;
    if (!cid || !m) return;
    const nextWatched = !Boolean(m.watched);
    try {
      await api("/api/notifications/watch", {
        method: "POST",
        body: JSON.stringify({ conversation_id: cid, watched: nextWatched }),
      });
      m.watched = nextWatched;
      patchLocalConversation(cid, { watched: nextWatched });
      $("action-modal").classList.add("hidden");
      showToast(nextWatched ? "已关注该会话提醒" : "已取消关注");
    } catch (err) {
      showToast(err.message);
    }
  });

  $("act-pin").addEventListener("click", () => {
    const pinned = Boolean(state.activeDetail?.meta?.pinned);
    updateActiveAnnotations({ pinned: !pinned }, pinned ? "已取消置顶" : "已置顶");
  });

  $("act-mark-unread").addEventListener("click", async () => {
    const cid = state.activeConvId;
    if (!cid) return;
    try {
      await api(`/api/conversations/${encodeURIComponent(cid)}/read`, {
        method: "POST",
        body: JSON.stringify({ read: false }),
      });
      patchLocalConversation(cid, { unread: true });
      $("action-modal").classList.add("hidden");
      showToast("已标为未读");
      location.hash = "";
    } catch (err) {
      showToast(err.message);
    }
  });

  $("act-rename").addEventListener("click", () => {
    const cur = state.activeDetail?.meta?.title || "";
    const next = prompt("输入新的会话标题：", cur);
    if (next && next.trim() && next.trim() !== cur) {
      updateActiveAnnotations({ title: next.trim() }, "已重命名");
    }
  });

  $("act-archive").addEventListener("click", () => {
    const archived = Boolean(state.activeDetail?.meta?.archived);
    updateActiveAnnotations({ archived: !archived }, archived ? "已取消归档" : "已归档");
  });

  $("act-copy-id").addEventListener("click", async () => {
    if (!state.activeConvId) return;
    const ok = await copyToClipboard(state.activeConvId);
    $("action-modal").classList.add("hidden");
    showToast(ok ? "已复制会话 ID" : "复制失败");
  });

  $("msg-input").addEventListener("input", (ev) => autoResizeTextarea(ev.target));
  $("msg-input").addEventListener("keydown", (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") {
      ev.preventDefault();
      $("send-form").requestSubmit();
    }
  });
  const bindPasteUpload = (el, target) => {
    el?.addEventListener("paste", (ev) => {
      const items = ev.clipboardData?.files;
      if (items && items.length > 0) {
        ev.preventDefault();
        uploadFilesToTarget(items, target);
      }
    });
  };
  bindPasteUpload($("msg-input"), "msg");
  bindPasteUpload($("new-prompt"), "new");

  const bindFileButton = (btnId, inputId, target) => {
    const btn = $(btnId);
    const inp = $(inputId);
    if (!btn || !inp) return;
    btn.addEventListener("click", () => {
      inp.value = "";
      inp.click();
    });
    inp.addEventListener("change", () => {
      if (inp.files?.length) {
        uploadFilesToTarget(inp.files, target);
      }
      inp.value = "";
    });
  };
  bindFileButton("msg-pick-file-btn", "msg-file-input", "msg");
  bindFileButton("new-pick-file-btn", "new-file-input", "new");

  $("send-form").addEventListener("submit", handleSendMessage);

  // Copy code, attachment removal, ask_question selection, image lightbox & modal close delegation
  document.addEventListener("click", async (ev) => {
    const readerButton = ev.target.closest("[data-reader]");
    if (readerButton) return expandReader(readerButton);
    const fullText = ev.target.closest("[data-tool-ref]");
    if (fullText) return readToolText(fullText);
    const askOptBtn = ev.target.closest(".ask-opt-btn[data-ask-card]");
    if (askOptBtn) {
      const cardKey = askOptBtn.dataset.askCard;
      const qi = Number(askOptBtn.dataset.askQi || "0");
      const oi = Number(askOptBtn.dataset.askOi || "0");
      const multi = askOptBtn.dataset.askMulti === "1";
      const cur = (state.askSelections[cardKey] = state.askSelections[cardKey] || {});
      const prev = Array.isArray(cur[qi]) ? [...cur[qi]] : [];
      if (multi) {
        const idx = prev.indexOf(oi);
        if (idx >= 0) prev.splice(idx, 1);
        else prev.push(oi);
        cur[qi] = prev.sort((a, b) => a - b);
      } else {
        cur[qi] = prev.includes(oi) ? [] : [oi];
      }
      if (state.activeDetail?.items) {
        renderMessages(state.activeDetail.items, false);
      }
      return;
    }

    const askActBtn = ev.target.closest("[data-ask-action][data-ask-card]");
    if (askActBtn) {
      const action = askActBtn.dataset.askAction;
      const cardKey = askActBtn.dataset.askCard;
      const replyText = buildAskSelectionReplyText(cardKey);
      if (!replyText) {
        showToast("请先点选至少一个选项", 2200);
        return;
      }
      if (action === "copy") {
        const ok = await copyToClipboard(replyText);
        showToast(ok ? "已复制所选方案" : "复制失败，请手动复制", 2000);
        return;
      }
      if (action === "fill") {
        $("detail-view").classList.remove("reading");
        if (state.activeConvId) {
          state.subagentComposerUnlocked[state.activeConvId] = true;
          if (state.activeDetail) renderDetailHeader(state.activeDetail);
        }
        const input = $("msg-input");
        input.value = input.value.trim() ? `${input.value.trim()}\n${replyText}` : replyText;
        autoResizeTextarea(input);
        input.focus();
        showToast("已填入输入框，可补充后发送", 2000);
        return;
      }
      if (action === "send") {
        const cid = state.activeConvId;
        if (!cid) return;
        askActBtn.disabled = true;
        const origTxt = askActBtn.textContent;
        askActBtn.textContent = "发送中…";
        try {
          const res = await api(`/api/conversations/${encodeURIComponent(cid)}/messages`, {
            method: "POST",
            body: JSON.stringify({ content: replyText }),
          });
          delete state.askSelections[cardKey];
          showToast(`已发送回应 (${res.duration_ms || 0}ms)`);
          syncNativeWatchState(true);
          setTimeout(() => refreshActiveConversation(), 800);
          setTimeout(() => refreshActiveConversation(), 2500);
        } catch (err) {
          showToast(err.message, 3800);
        } finally {
          askActBtn.disabled = false;
          askActBtn.textContent = origTxt;
        }
        return;
      }
    }

    const rmBtn = ev.target.closest("[data-remove-attach]");
    if (rmBtn) {
      const [target, tempId] = String(rmBtn.dataset.removeAttach || "").split(":");
      if (target && tempId) removeQueuedAttachment(target, tempId);
      return;
    }

    const lbImg = ev.target.closest("[data-lightbox-url]");
    if (lbImg) {
      openImageLightbox(lbImg.dataset.lightboxUrl, lbImg.dataset.lightboxCaption || "");
      return;
    }

    const copyBtn = ev.target.closest(".copy-btn, .copy-code-btn");
    if (copyBtn) {
      ev.stopPropagation();
      const text = resolveCopyText(copyBtn);
      const ok = await copyToClipboard(text);
      setCopyButtonFeedback(copyBtn, ok);
      return;
    }

    const inlineCode = ev.target.closest(".markdown-body code[data-inline-copy]");
    if (inlineCode && !inlineCode.closest("pre") && !inlineCode.closest("a")) {
      const selected = window.getSelection ? String(window.getSelection()).trim() : "";
      if (!selected) {
        const text = inlineCode.textContent || "";
        if (text) {
          const ok = await copyToClipboard(text);
          if (ok) {
            inlineCode.classList.add("copied");
            if (inlineCode._copyTimer) clearTimeout(inlineCode._copyTimer);
            inlineCode._copyTimer = setTimeout(() => {
              inlineCode.classList.remove("copied");
              inlineCode._copyTimer = null;
            }, 900);
            showToast("已复制代码片段", 1600);
          } else {
            showToast("复制失败，请手动长按选择复制", 2600);
          }
          return;
        }
      }
    }

    const shareTarget = ev.target.closest("[data-share-target]");
    if (shareTarget) {
      if (shareTarget.dataset.shareTarget === "current" && state.activeConvId) {
        applyShareToConversation(state.activeConvId);
      } else if (shareTarget.dataset.shareTarget === "new") {
        applyShareToNewConversation();
      }
      return;
    }

    const shareCidBtn = ev.target.closest("[data-share-cid]");
    if (shareCidBtn) {
      applyShareToConversation(shareCidBtn.dataset.shareCid);
      return;
    }

    const closeBtn = ev.target.closest("[data-close]");
    if (closeBtn) {
      const id = closeBtn.dataset.close;
      if (id === "new-modal") clearAttachmentQueue("new", true);
      if (id === "share-modal") {
        closeShareModal(true);
        return;
      }
      $(id)?.classList.add("hidden");
      return;
    }

    if (ev.target.classList.contains("modal-backdrop")) {
      if (ev.target.id === "new-modal") clearAttachmentQueue("new", true);
      if (ev.target.id === "share-modal") {
        closeShareModal(true);
        return;
      }
      ev.target.classList.add("hidden");
    }
  });

  let previousTop = 0;
  let scrollRafPending = false;
  $("chat-scroll").addEventListener("scroll", () => {
    if (scrollRafPending) return;
    scrollRafPending = true;
    requestAnimationFrame(() => {
      scrollRafPending = false;
      const sc = $("chat-scroll");
      const remaining = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
      const view = $("detail-view");
      if (sc.scrollTop < previousTop && remaining > 220 && !$("composer-footer").contains(document.activeElement)) {
        view.classList.add("reading");
      } else if (sc.scrollTop > previousTop && remaining < 24 && view.classList.contains("reading")) {
        view.classList.remove("reading");
        requestAnimationFrame(() => {
          sc.scrollTop = sc.scrollHeight;
        });
      }
      previousTop = sc.scrollTop;
      $("scroll-bottom-btn").classList.toggle("hidden", remaining < 120);
    });
  }, { passive: true });
  $("quick-reply").addEventListener("click", () => {
    $("detail-view").classList.remove("reading");
    $("msg-input").focus();
  });

  $("scroll-bottom-btn").addEventListener("click", () => {
    $("detail-view").classList.remove("reading");
    const sc = $("chat-scroll");
    sc.scrollTo({ top: sc.scrollHeight, behavior: "smooth" });
  });

  window.addEventListener("hashchange", syncRoute);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      closeSSE();
    } else {
      handleAppResume();
    }
  });
  window.addEventListener("focus", () => {
    if (!state.sse) {
      handleAppResume();
    }
  });
  window.addEventListener("pageshow", (ev) => {
    if (ev.persisted || !state.sse) {
      handleAppResume();
    }
  });
  window.addEventListener("online", () => handleNetworkChange());
  window.__agyOnResume = () => handleAppResume();
  window.__agyOnNetworkChange = () => handleNetworkChange();
  window.__agyOpenConversation = (cid) => {
    if (!cid) return;
    for (const id of [
      "share-modal",
      "image-lightbox",
      "handoff-modal",
      "project-modal",
      "list-menu-modal",
      "quota-modal",
      "ctx-modal",
      "action-modal",
      "artifacts-modal",
      "new-modal",
    ]) {
      if (id === "share-modal") closeShareModal(true);
      else $(id)?.classList.add("hidden");
    }
    state.pendingOpenScrollMode = { cid, mode: "last-reply-start" };
    const targetHash = `#/c/${cid}`;
    if (location.hash === targetHash) {
      openDetail(cid);
    } else {
      location.hash = targetHash;
    }
  };
  window.__agyReceiveShare = (payload) => {
    openShareModal(payload);
  };

  const syncFocusedSheetTextarea = () => {
    const active = document.activeElement;
    if (active && active.classList?.contains("field-textarea")) {
      ensureSheetFieldVisible(active);
      requestAnimationFrame(() => ensureSheetFieldVisible(active));
    }
  };
  window.addEventListener("resize", syncFocusedSheetTextarea);
  window.visualViewport?.addEventListener("resize", syncFocusedSheetTextarea);

  window.__agyHandleBack = () => {
    const reader = Array.from(document.querySelectorAll("dialog.board-reader[open]")).pop();
    if (reader) {
      reader.close();
      return true;
    }
    for (const id of [
      "share-modal",
      "image-lightbox",
      "handoff-modal",
      "project-modal",
      "list-menu-modal",
      "quota-modal",
      "ctx-modal",
      "action-modal",
      "artifacts-modal",
      "new-modal",
    ]) {
      const el = $(id);
      if (el && !el.classList.contains("hidden")) {
        if (id === "new-modal") clearAttachmentQueue("new", true);
        if (id === "share-modal") {
          closeShareModal(true);
          return true;
        }
        el.classList.add("hidden");
        return true;
      }
    }
    const searchRow = $("search-row");
    if (!state.activeConvId && searchRow && !searchRow.classList.contains("hidden")) {
      searchRow.classList.add("hidden");
      if (state.searchQuery) {
        $("search-input").value = "";
        state.searchQuery = "";
        loadConversations(false);
      } else {
        syncListMenuIndicator();
      }
      return true;
    }
    if (state.activeConvId) {
      location.hash = "";
      return true;
    }
    return false;
  };
}

// ---------------------------------------------------------------------------
// Auth Gate & Native Server Settings
// ---------------------------------------------------------------------------

function showAuthGate(errMsg = "") {
  const gate = $("auth-gate");
  if (!gate) return;
  gate.classList.remove("hidden");
  const errEl = $("auth-error");
  if (errEl) {
    if (errMsg) {
      errEl.textContent = errMsg;
      errEl.classList.remove("hidden");
    } else {
      errEl.classList.add("hidden");
    }
  }
  const nativeBtn = $("auth-native-settings-btn");
  if (nativeBtn) {
    const hasNative = typeof window.AndroidBridge?.openServerSettings === "function";
    nativeBtn.classList.toggle("hidden", !hasNative);
  }
}

function hideAuthGate() {
  $("auth-gate")?.classList.add("hidden");
  $("auth-error")?.classList.add("hidden");
}

async function performTokenLogin(token) {
  const clean = String(token || "").trim();
  if (!clean) throw new Error("请输入访问口令");
  const res = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: clean }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `验证失败 (${res.status})`);
  }
  return data;
}

function extractHashToken() {
  const h = location.hash || "";
  const m = h.match(/^#token=([^&]+)/);
  if (!m) return "";
  try {
    history.replaceState(null, "", location.pathname + location.search);
  } catch {}
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return m[1].trim();
  }
}

async function bootstrapAuth(initialHashToken = "") {
  const hashToken = initialHashToken || extractHashToken();
  if (hashToken) {
    try {
      await performTokenLogin(hashToken);
    } catch {}
  }

  let me = null;
  try {
    const res = await fetch("/api/auth/me", { credentials: "same-origin" });
    me = await res.json().catch(() => null);
  } catch {
    me = null;
  }

  if (!me) {
    state.authenticated = true;
    return true;
  }

  state.authRequired = Boolean(me.auth_required);
  if (me.authenticated) {
    state.authenticated = true;
    if (me.capabilities && typeof me.capabilities.can_stop === "boolean") {
      state.canStop = me.capabilities.can_stop;
    }
    if (me.capabilities && typeof me.capabilities.can_check_quota === "boolean") {
      state.canCheckQuota = me.capabilities.can_check_quota;
    }
    hideAuthGate();
    return true;
  }

  state.authenticated = false;
  showAuthGate();
  return false;
}

function bindAuthAndNativeControls() {
  const settingsBtn = $("server-settings-btn");
  if (settingsBtn && typeof window.AndroidBridge?.openServerSettings === "function") {
    settingsBtn.classList.remove("hidden");
    settingsBtn.addEventListener("click", () => {
      $("list-menu-modal")?.classList.add("hidden");
      try {
        window.AndroidBridge.openServerSettings();
      } catch {}
    });
  }

  $("auth-native-settings-btn")?.addEventListener("click", () => {
    try {
      window.AndroidBridge?.openServerSettings?.();
    } catch {}
  });

  $("auth-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const input = $("auth-token-input");
    const btn = $("auth-submit-btn");
    const errEl = $("auth-error");
    if (errEl) errEl.classList.add("hidden");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "验证中…";
    }
    try {
      await performTokenLogin(input?.value || "");
      if (input) input.value = "";
      const ok = await bootstrapAuth();
      if (ok) {
        await syncRoute();
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || "验证失败";
        errEl.classList.remove("hidden");
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "验证并进入";
      }
    }
  });
}

async function init() {
  initTheme();
  bindEvents();
  bindAuthAndNativeControls();
  setInterval(refreshRelativeTimesInDOM, 30000);
  let authed = false;
  const hashToken = extractHashToken();
  if (!hashToken) {
    const initRoute = parseRoute();
    const prefetchCtrl = new AbortController();
    const prefetchPromise = initRoute
      ? fetch(`/api/conversations/${encodeURIComponent(initRoute)}?limit=50&mark_read=1`, {
          credentials: "same-origin",
          signal: prefetchCtrl.signal,
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)
      : fetch("/api/conversations?limit=200", {
          credentials: "same-origin",
          signal: prefetchCtrl.signal,
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
    authed = await bootstrapAuth();
    if (!authed) {
      prefetchCtrl.abort();
    } else {
      const prefetched = await prefetchPromise;
      document.querySelectorAll("dialog.board-reader").forEach((dialog) => dialog.close());
      if (initRoute) {
        await openDetail(initRoute, prefetched);
      } else {
        openList(prefetched);
      }
    }
  } else {
    authed = await bootstrapAuth(hashToken);
    if (authed) {
      await syncRoute();
    }
  }
  try {
    window.AndroidBridge?.onWebReady?.();
  } catch {}
}

init();
