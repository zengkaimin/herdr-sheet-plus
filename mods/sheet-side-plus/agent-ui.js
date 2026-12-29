// Modular UI helpers for the Agents panel, isolated from upstream sheet-side
// logic so future Herdr upgrades only require re-applying tiny hook calls.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, hc, shared, setShared, window, run } from "herdr";
import { projectMark, readable } from './marks.js';

export const activeOnlyOn = () => shared("agents.activeOnly") === true;
export const toggleActiveOnly = () => setShared("agents.activeOnly", !activeOnlyOn());

// Uniform 14x14 mark for every space group header so space names align vertically
// regardless of whether a project has a custom icon or falls back to a letter badge.
export function spaceGroupMark(spaceId, label, t) {
  return spaceId ? projectMark(spaceId,label,t,14) : null;
}

// Calm status indicator with minimal hierarchy (zero harsh red or "!" symbols):
// Waiting (theme accent pill/dot) > Done (green pill/dot) > Working (spinner) > Idle (subtle hollow ring).
export function statusBadge(t, status, compact = false) {
  if (status === "blocked" && !compact) {
    return h_flex().h(18).px(6).flex_none().items_center().justify_center().rounded(5)
      .bg(t.accent + "1c").text_color(readable(t.accent,t.selected,t.foreground)).text_size(10.5).font_medium()
      .child("Waiting");
  }
  if (status === "done" && !compact) {
    return h_flex().h(18).px(6).flex_none().items_center().justify_center().rounded(5)
      .bg(t.done + "1a").text_color(readable(t.done,t.selected,t.foreground)).text_size(10.5).font_medium()
      .child("Done");
  }
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  if (status === "blocked") return slot.child(div().size(6).rounded_full().bg(t.accent));
  const dot = div().size(5.5).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.25).border_color(t.idle ?? t.dim).opacity(0.45));
  return status === "done" ? slot.child(div().size(6).rounded_full().bg(t.done)) : slot;
}

export function groupDivider(t) {
  return div().mx(8).my(7).h(1).flex_none().bg(t.border).opacity(0.6);
}

export function rowTint(t, status, focused) {
  if (focused) return t.selected;
  if (status === "blocked") return t.accent + "12";
  if (status === "done") return t.done + "12";
  return null;
}

export function guideColor(t, status, focused = false) {
  if (focused) return t.accent;
  if (status === "blocked") return t.accent + "75";
  if (status === "done") return t.done + "70";
  if (status === "working") return t.working + "60";
  return t.border;
}

export function navShortcutHint(index) {
  if (index < 0 || index >= 5) return "";
  const mac = window()?.platform === "macos";
  return mac ? `⇧⌘${index + 1}` : `Ctrl+Shift+${index + 1}`;
}

export function activeFilterPill(t, list = [], showCounts = false, compact = false) {
  const on = activeOnlyOn();
  const blocked = list.filter(a => a.status === "blocked").length;
  const done = list.filter(a => a.status === "done").length;
  const working = list.filter(a => a.status === "working").length;
  const kept = list.filter(a => a.status === "idle" && (a.focused || a.pinned)).length;
  const activeCount = blocked + done + working;
  const dotColor = showCounts ? null : blocked > 0 ? t.accent : done > 0 ? t.done : working > 0 ? t.working : null;
  const label = compact ? String(activeCount) : `Active ${activeCount}`;
  const breakdown = `${blocked} waiting · ${done} done · ${working} working`;
  const filter = on ? 'Show all sessions' : 'Show only active agents';
  return h_flex()
    .id("sheet-agents-active-filter")
    .h(20)
    .px(6)
    .gap(5)
    .flex_none()
    .items_center()
    .rounded(5)
    .border_1()
    .text_size(10.5)
    .font_medium()
    .cursor_pointer()
    .when(on, el => el.bg(t.accent + "22").border_color(t.accent + "66").text_color(readable(t.accent,t.selected,t.foreground)))
    .when(!on, el => el.border_color(t.border).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
    .accessibility_label(filter+' · '+breakdown)
    .tooltip(breakdown+'\n'+filter+(kept ? ' · '+kept+' pinned/current kept visible' : ''))
    .on_click((_e, cx) => {
      toggleActiveOnly();
      cx.notify();
    })
    .when(Boolean(dotColor), el => el.child(div().size(5).rounded_full().flex_none().bg(on ? t.accent : dotColor)))
    .child(label);
}

// Use the same compact status marks as the Agents rail. Each count cycles its
// own live group; a new arrival can't redirect a click to another machine.
export function statusCounts(t, list, id, getLive, limit = 3) {
  const labels = {blocked:'waiting',done:'finished',working:'running'};
  const groups = Object.keys(labels).map(status => ({
    status, n:list.filter(a => a.status === status).length,
  })).filter(g => g.n);
  if (!groups.length) return null;
  return h_flex().gap(1).items_center().flex_none().children(groups.slice(0,limit).map(({status,n}) => {
    const tip = 'Go to next ' + labels[status] + ' agent · ' + n;
    return h_flex().id('summary-'+id+'-'+status).h(21).px(3).gap(1).items_center().rounded(5)
      .cursor_pointer().text_size(11).text_color(readable(t.muted,t.chrome,t.foreground))
      .tooltip(tip).accessibility_label(tip).hover(s => s.bg(t.selected))
      .on_click((_e,cx) => {
        cx.stop_propagation();
        const live = getLive().filter(a => a.status === status && a.pane);
        if (!live.length) return;
        const target = live[(live.findIndex(a => a.focused) + 1) % live.length];
        if (target) run('pane.focus',{pane:target.pane});
      }).child(statusBadge(t,status,true)).child(String(n));
  }));
}

// --- Agent live tail preview (event-driven, zero polling) ---

const RULE_LINE = /^[\s─━═\-╭╮╰╯│┃┌┐└┘├┤┬┴┼=~_*]+$/;
const PROMPT_ONLY = /^│?\s*[>›❯$%#]\s*│?$/;
const STATUS_BAR_LINE = /^[\s─━═\-╭╮╰╯│┃┌┐└┘├┤┬┴┼∶:.·•⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⢿⣻⣽⣾⣷⣯⣟⡿⏳🔄]+(?:working|thinking|loading|generating|processing|pondering|reasoning|streaming|running)(?:[\s─━═\-╭╮╰╯│┃┌┐└┘├┤┬┴┼.…·\dsm]*(?:\([^)]*\))?[\s─━═\-╭╮╰╯│┃┌┐└┘├┤┬┴┼.…·]*)?$/i;
const FOOTER_BOUNDARY = [
  /^╭[─━]+╮$/,
  /^[─━═]{12,}$/,
  STATUS_BAR_LINE,
  /^›\s*Ask\b/i,
  /^>\s*Try\b/i,
  /^Auto\s*\(/,
  /^Worked\s+for\s+\d/i,
];
const CHROME_LINE = [
  STATUS_BAR_LINE,
  /\?\s*for shortcuts/i,
  /\bf2 to view\b/i,
  /\besc to (?:cancel|interrupt|stop)\b/i,
  /\bpress\s+esc\s+to\s+(?:stop|cancel|interrupt)\b/i,
  /\bshift\+tab\b/i,
  /\bfor agents\b/i,
  /\bctrl\+o to expand\b/i,
  /^\[hc\]\s+only its screen\b/i,
  /^Took\s+[\d.]+(?:ms|s|m)\b/i,
  /^↑[\d.]+[kKmM]?\s+↓[\d.]+/,
  /\[[█▓▒░=■□#\-\s]{4,}\]/,
  /^\[⏱/,
  /\bGHOSTTY\b/,
  /\/diagnostics\b/,
  /\bbypass permissions\b/i,
  /\baccept edits\b/i,
  /^~\/.*\s+[•·]\s+/,
  /\s+[•·]\s+~\/.*$/,
  /^auto\s+[•·]\s+/i,
  /^●\s*\[\d{2}:\d{2}:\d{2}\]/,
  /^Worked\s+for\s+\d/i,
  /Heads up,\s+you have less than\s+\d+%\s+of your\s+[\w-]+\s+limit left/i,
  /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⢿⣻⣽⣾⣷⣯⣟⡿]\s+/,
  /^[\s∶:.·•⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⢿⣻⣽⣾⣷⣯⣟⡿⏳🔄]*(?:thinking|working|loading|generating|processing|pondering|reasoning|streaming)[\s.…·]*(?:\([^)]*\))?$/i,
];
const GENERIC_STATUS_ONLY = /^(?:thinking|working|loading|generating|processing|running command|pondering|reasoning|streaming)[\s.…·\dsm]*(?:\([^)]*\))?$/i;
const BLOCKED_PROMPT = /(?:allow|approve|permission|confirm|proceed|continue|yes\s*\/\s*no|\[y\/n\]|\(y\/n\)|是否|确认|允许|批准|[?？]$)/i;

function isChrome(line) {
  return !line || RULE_LINE.test(line) || PROMPT_ONLY.test(line) || CHROME_LINE.some(rx => rx.test(line));
}

function stripPrefix(line) {
  return line
    .replace(/^│\s*/, "")
    .replace(/\s*│$/, "")
    .replace(/^[∶:.·•\-*●○▸▹▪▫⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⢿⣻⣽⣾⣷⣯⣟⡿]+\s+/, "")
    .replace(/\s*\((?:ctrl\+o to expand|press esc to (?:stop|cancel))\)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Extracts a concise, human-readable 1-line summary of what an agent just finished
// or is asking for, stripping TUI footers/borders/prompts across Pi, Antigravity,
// Droid, Codex and Claude Code.
export function extractTailLine(rawText, status) {
  if (!rawText) return "";
  const lines = rawText
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .slice(-36);
  if (!lines.length) return "";

  // When blocked, first check near the bottom for an explicit permission/question line
  // (approval prompts often sit inside or below a horizontal rule).
  if (status === "blocked") {
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 14); i--) {
      const line = lines[i];
      if (isChrome(line)) continue;
      const cleaned = stripPrefix(line);
      if (cleaned.length >= 6 && BLOCKED_PROMPT.test(cleaned)) {
        return cleaned.slice(0, 120);
      }
    }
  }

  // Locate the top of the bottom TUI input/footer block (within last 12 lines).
  let cut = lines.length;
  const floor = Math.max(0, lines.length - 12);
  for (let i = lines.length - 1; i >= floor; i--) {
    if (FOOTER_BOUNDARY.some(rx => rx.test(lines[i])) || PROMPT_ONLY.test(lines[i])) {
      cut = i;
    }
  }

  const content = [];
  for (let i = cut - 1; i >= 0 && content.length < 3; i--) {
    const line = lines[i];
    if (isChrome(line)) continue;
    const cleaned = stripPrefix(line);
    if (!cleaned || cleaned.length < 3 || GENERIC_STATUS_ONLY.test(cleaned)) continue;
    content.unshift(cleaned);
  }
  // Fallback if everything was below the detected boundary.
  if (!content.length) {
    for (let i = lines.length - 1; i >= 0 && content.length < 2; i--) {
      if (isChrome(lines[i])) continue;
      const cleaned = stripPrefix(lines[i]);
      if (cleaned.length >= 3 && !GENERIC_STATUS_ONLY.test(cleaned)) content.unshift(cleaned);
    }
  }
  if (!content.length) return "";

  let last = content[content.length - 1];
  // Join a short wrapped trailing line with the previous line so trailing fragments
  // read as a complete sentence.
  if (content.length >= 2 && last.length < 26 && !/^(?:\d+\.|[-*•])/.test(last)) {
    const prev = content[content.length - 2];
    const sep = /[\u4e00-\u9fff]$/.test(prev) && /^[\u4e00-\u9fff]/.test(last) ? "" : " ";
    last = `${prev}${sep}${last}`;
  }
  return last.slice(0, 120);
}

const TAIL_CONCURRENCY = 3;
const HOVER_TTL_MS = 10000;

export class AgentTailCache {
  constructor(persist) {
    this.persist = persist;
    this.entries = new Map();
    this.queued = new Map();
    this.running = 0;
  }

  get(address) {
    return this.entries.get(address)?.text || '';
  }

  // Each status transition owns a fresh object, including when a terminal
  // disappears and returns with the same address and sequence number.
  sync(list, cx) {
    if (!this.persist || !cx || checking()) return;
    const live = new Set();
    const visible = window()?.visible !== false;
    for (const a of list) {
      live.add(a.address);
      const key = JSON.stringify([a.pane,a.status,a.seq,a.since]);
      let entry = this.entries.get(a.address);
      if (entry?.key !== key) {
        this.queued.delete(a.address);
        entry = {key,address:a.address,status:a.status};
        this.entries.set(a.address,entry);
      }
      if (visible && !entry.at && (a.status === 'blocked' || a.status === 'done'))
        this.enqueue(entry,true,cx);
    }
    for (const addr of this.entries.keys()) {
      if (live.has(addr)) continue;
      this.entries.delete(addr);
      this.queued.delete(addr);
    }
  }

  onHover(agent, cx) {
    const entry = this.entries.get(agent?.address);
    if (!entry || Date.now() - entry.at < HOVER_TTL_MS) return;
    this.enqueue(entry,false,cx);
  }

  enqueue(entry, settle, cx) {
    if (entry.busy || this.entries.get(entry.address) !== entry) return;
    entry.busy = true;
    this.queued.set(entry.address,{entry,settle});
    if (this.running >= TAIL_CONCURRENCY) return;
    this.running++;
    cx.spawn(async cx => {
      try {
        while (this.queued.size) {
          const next = this.queued.values().next().value;
          this.queued.delete(next.entry.address);
          await this.fetchOne(next.entry,next.settle,cx);
        }
      } finally { this.running--; }
    });
  }

  async fetchOne(entry, settle, cx) {
    const {address,status} = entry;
    let text;
    try {
      const result = await hc(['read',address]);
      if (result.code === 0) text = extractTailLine(result.stdout,status);
    } catch {} // An offline machine can drop a read without an exit code.
    if (this.entries.get(address) !== entry) return;
    entry.busy = false;
    entry.at = Date.now();
    // Keep a successful read from this generation if the settle read failed.
    const next = text ?? entry.text ?? 'Preview unavailable';
    if (next !== entry.text) { entry.text = next; cx.notify(); }
    if (settle) cx.timer.after(1200,cx => this.enqueue(entry,false,cx));
  }
}

export function tailPreviewLine(t, text, status) {
  return div()
    .pl(21)
    .pr(4)
    .pb(4)
    .min_w(0)
    .truncate()
    .text_size(11)
    .text_color(readable(status === 'blocked' ? t.accent : t.muted,t.hover,t.foreground))
    .child(text);
}
