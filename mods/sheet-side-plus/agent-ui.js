// Modular UI helpers for the Agents panel, isolated from upstream sheet-side
// logic so future Herdr upgrades only require re-applying tiny hook calls.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, hc, shared, setShared, window } from "herdr";
import { iconTile } from "./icons.js";
import { contrastInk, markFill } from "./spaces.js";

const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
const URGENCY = { blocked: 4, done: 3, working: 2, idle: 1 };

export const activeOnlyOn = () => shared("agents.activeOnly") === true;
export const toggleActiveOnly = () => setShared("agents.activeOnly", !activeOnlyOn());

export function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Strips redundant space-name suffixes/prefixes in grouped view ("task | acme-web" -> "task",
// "π - pulse-api" -> "Pi") and normalizes raw process names or CLI flag titles
// ("agy --conversation=5b..." -> "Antigravity").
const RAW_CLI_TITLE = /^(?:agy|antigravity|claude|codex|pi|droid|opencode|gemini|grok|hermes|kiro-cli|qodercli|goose|amp|crush|omp|pig)\s+--?[a-z0-9]/i;

export function cleanAgentTitle(raw, spaceName, program) {
  let text = (raw ?? "").trim();
  const progName = program?.name?.trim() || "";
  if (spaceName) {
    const escaped = escapeRegex(spaceName.trim());
    if (escaped) {
      text = text
        .replace(new RegExp(`\\s*[|\\-–—·:]\\s*${escaped}$`, "i"), "")
        .replace(new RegExp(`^${escaped}\\s*[|\\-–—·:]\\s*`, "i"), "")
        .trim();
    }
  }
  if (!text) return progName || raw || "";
  if (progName && RAW_CLI_TITLE.test(text)) return progName;
  if (program?.key) {
    const lower = text.toLowerCase();
    const key = program.key.toLowerCase();
    if (lower === key && progName) return progName;
    if (progName && lower.startsWith(`${key} -`)) return progName;
  }
  if (text === "agy" && progName) return progName;
  if ((text === "π" || text === "pi") && progName) return progName;
  return text;
}

// Uniform 14x14 mark for every space group header so space names align vertically
// regardless of whether a project has a custom icon or falls back to a letter badge.
export function spaceGroupMark(spaceId, label, t) {
  if (!spaceId) return null;
  const iconPath = (shared("space.icons") ?? {})[spaceId];
  if (iconPath) return iconTile(iconPath, 14, 4, t);
  const color = (shared("space.colors") ?? {})[spaceId];
  const fill = markFill(t, color);
  const name = label || "?";
  const glyph = EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
  return h_flex()
    .size(14)
    .flex_none()
    .rounded(4)
    .bg(fill)
    .items_center()
    .justify_center()
    .text_size(8.5)
    .font_bold()
    .text_color(contrastInk(fill, t))
    .child(glyph);
}

// Calm status indicator with minimal hierarchy (zero harsh red or "!" symbols):
// Waiting (theme accent pill/dot) > Done (green pill/dot) > Working (spinner) > Idle (subtle hollow ring).
export function statusBadge(t, status, compact = false) {
  if (status === "blocked" && !compact) {
    return h_flex().h(18).px(6).flex_none().items_center().justify_center().rounded(5)
      .bg(t.accent + "1c").text_color(t.accent).text_size(10.5).font_medium()
      .child("Waiting");
  }
  if (status === "done" && !compact) {
    return h_flex().h(18).px(6).flex_none().items_center().justify_center().rounded(5)
      .bg(t.done + "1a").text_color(t.done).text_size(10.5).font_medium()
      .child("Done");
  }
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  if (status === "blocked") return slot.child(div().size(6).rounded_full().bg(t.accent));
  const dot = div().size(5.5).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.25).border_color(t.idle ?? t.dim).opacity(0.45));
  return status === "done" ? slot.child(div().size(6).rounded_full().bg(t.done)) : slot;
}

// Keep pinned groups first, float space groups with active agents (blocked > done > working)
// above purely idle groups, AND sort members inside each space group by urgency so active
// agents always appear first under their project.
export function orderSpaceGroups(groups) {
  const memberRank = ({ state, agent }) => Math.max(URGENCY[state] ?? 0, URGENCY[agent.status] ?? 0);
  const prepared = groups.map((g, idx) => {
    const members = g.id === "pinned"
      ? g.members
      : g.members
          .map((m, mi) => ({ m, mi, r: memberRank(m) }))
          .sort((a, b) => b.r - a.r || a.mi - b.mi)
          .map(x => x.m);
    const rank = g.id === "pinned"
      ? 10
      : members.reduce((top, m) => Math.max(top, memberRank(m)), 1);
    return { g: { ...g, members, active: rank > 1 }, idx, rank };
  });
  return prepared
    .sort((a, b) => (b.rank > 1 || a.rank > 1 ? b.rank - a.rank : 0) || a.idx - b.idx)
    .map(x => x.g);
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

export function agentsSummaryTitle(t, list) {
  const blocked = list.filter(a => a.status === "blocked").length;
  const done = list.filter(a => a.status === "done").length;
  return h_flex().gap(6).items_center()
    .child("Agents")
    .when(list.length > 0, el => el.child(div().text_color(t.dim).opacity(0.8).child(String(list.length))))
    .when(blocked > 0, el => el.child(div().text_color(t.accent).child(`· ${blocked} wait`)))
    .when(done > 0 && blocked === 0, el => el.child(div().text_color(t.done).child(`· ${done} done`)));
}

export function activeFilterPill(t, list = []) {
  const on = activeOnlyOn();
  const blocked = list.filter(a => a.status === "blocked").length;
  const done = list.filter(a => a.status === "done").length;
  const working = list.filter(a => a.status === "working").length;
  const activeCount = blocked + done + working;
  const dotColor = blocked > 0 ? t.accent : done > 0 ? t.done : working > 0 ? t.working : null;
  const label = activeCount > 0 ? `Active ${activeCount}` : "Active";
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
    .when(on, el => el.bg(t.accent + "22").border_color(t.accent + "66").text_color(t.accent))
    .when(!on, el => el.border_color(t.border).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
    .tooltip(on ? "Showing active agents only · click to show all" : "Filter to active agents (working / done / needs you)")
    .on_click((_e, cx) => {
      toggleActiveOnly();
      cx.notify();
    })
    .when(Boolean(dotColor), el => el.child(div().size(5).rounded_full().flex_none().bg(on ? t.accent : dotColor)))
    .child(label);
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
    this.entries = new Map(); // address -> { text, key, at }
    this.queued = new Map();  // address -> { status, key, settle }
    this.inflight = new Set();
    this.draining = false;
  }

  get(address) {
    return this.entries.get(address)?.text || "";
  }

  // Called during render with fresh cx:
  // Only fetch inline previews for blocked/done agents (working rows stay calm single-line;
  // hovering any row still fetches lazily via onHover for the tooltip).
  sync(list, cx) {
    if (!this.persist || !cx || checking() || window()?.visible === false) return;
    const live = new Set();
    for (const a of list) {
      live.add(a.address);
      const isUrgent = a.status === "blocked" || a.status === "done";
      if (!isUrgent) continue;
      const key = `${a.status}:${a.seq ?? 0}`;
      const cur = this.entries.get(a.address);
      if (this.inflight.has(a.address)) continue;
      if (cur?.key === key) continue;
      this.enqueue(a.address, a.status, key, true, cx);
    }
    for (const addr of this.entries.keys()) {
      if (!live.has(addr)) this.entries.delete(addr);
    }
  }

  // Refresh preview lazily on hover for any agent if stale (> 10s).
  onHover(agent, cx) {
    if (!this.persist || !cx || checking() || !agent) return;
    const cur = this.entries.get(agent.address);
    if (cur && Date.now() - cur.at < HOVER_TTL_MS) return;
    const key = `${agent.status}:${agent.seq ?? 0}`;
    this.enqueue(agent.address, agent.status, key, false, cx);
  }

  enqueue(address, status, key, settle, cx) {
    this.queued.set(address, { status, key, settle });
    if (this.draining || !cx) return;
    this.draining = true;
    cx.spawn(async (cx) => {
      try {
        while (this.queued.size) {
          const batch = [...this.queued.entries()];
          this.queued.clear();
          let i = 0;
          await Promise.all(Array.from({ length: Math.min(TAIL_CONCURRENCY, batch.length) }, async () => {
            while (i < batch.length) {
              const [addr, meta] = batch[i++];
              await this.fetchOne(addr, meta, cx);
            }
          }));
        }
      } finally {
        this.draining = false;
      }
    });
  }

  async fetchOne(address, { status, key, settle }, cx) {
    if (this.inflight.has(address)) return;
    this.inflight.add(address);
    try {
      const res = await hc(["read", address]);
      if (res.code === 0) {
        const text = extractTailLine(res.stdout, status);
        const prev = this.entries.get(address)?.text ?? "";
        this.entries.set(address, { text, key, at: Date.now() });
        if (text !== prev) cx.notify();
        // One delayed follow-up after status flip in case final terminal lines flushed slightly later.
        if (settle) {
          cx.timer.after(1200, (cx) => {
            const cur = this.entries.get(address);
            if (!cur || cur.key !== key || this.inflight.has(address)) return;
            this.enqueue(address, status, key, false, cx);
          });
        }
      }
    } catch {}
    finally {
      this.inflight.delete(address);
    }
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
    .text_color(status === "blocked" ? t.accent : t.muted)
    .opacity(status === "blocked" ? 0.88 : 0.82)
    .child(text);
}
