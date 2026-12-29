import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { agents, terminals, machines, panes, focused, spaces, hc, run, openOverlay, shared, setAgentOrder, window, layoutOptions } from "herdr";
import { connectedTerminals } from './tasks.js';
import { projectMark, readable } from './marks.js';
import { activeOnlyOn, toggleActiveOnly, spaceGroupMark, statusBadge, groupDivider, rowTint, guideColor, navShortcutHint, AgentTailCache, tailPreviewLine } from "./agent-ui.js";

const rank = { blocked: 4, done: 3, working: 2, idle: 1 };
const urgency = status => rank[status] ?? 0;
const sections = { blocked: "Waiting", done: "Done", working: "Working", idle: "Idle" };
const statusTone = (t, st) => st === "blocked" ? t.accent : t[st] ?? t.muted;
export const groupedBySpace = () => shared("agents.sort") === "grouped";

import { taskLabel, spaceHints, compactLabel } from './tasks.js';
import { blockKey, sessionSections, orderSpaceGroups, sectionOpen, navigationOrder } from './sessions.js';

function labelsFor(list, all, workspaces, hints) {
  const bySpace = new Map(workspaces.map(s => [s.id,s]));
  const tabs = new Map(workspaces.flatMap(s => s.tabs.map(tab => [tab.id, tab])));
  const byPane = new Map(panes().map(p => [p.pane,p]));
  const live = new Map(all.map(k => [k.address,k]));
  return new Map(list.map(a => {
    const label = taskLabel(bySpace.get(a.space) ?? {name:a.space_name}, tabs.get(a.tab), byPane.get(a.pane), a, live.get(a.address));
    const project = [a.space_name,hints.get(a.space)].filter(Boolean).join(' · ');
    return [a.address, {label,project,machine:bySpace.get(a.space)?.machine}];
  }));
}

function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function appIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

function mark(t, status, compact = false) {
  return statusBadge(t, status, compact);
}

// Agent address -> helpers folded (true) or shown (false), as the person last chose. Read fresh
// each time: several copies of this mod share the store, and none may write over another's click.
function helperChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
const saveHelperChoices = choices => localStorage.setItem("helpers.folded", JSON.stringify(choices));

export class AgentList {
  constructor(cx, persist) {
    this.persist = persist;
    this.editFocus = cx.focus_handle();
    this.edit = null;
    this.idleOpen = localStorage.getItem("sheet.idle.open") === "true";
    this.folded = new Set();
    this.expandedSessions = new Set();
    this.hoveredGroup = null;
    this.pendingPins = new Map();
    this.writingPins = new Set();
    this.restoringPins = new Set();
    this.tails = new AgentTailCache(persist);
    this.activeAt = -1;
    this.hovered = null;
    try { this.changed = JSON.parse(localStorage.getItem("agents.changed") ?? "{}"); }
    catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};

    if (persist) cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });
  }

  restorePins(all) {
    const stored = localStorage.getItem("agents.pendingPins");
    if (!stored) return;
    let pins;
    try { pins = JSON.parse(stored); } catch { return; }
    if (!Array.isArray(pins) || !pins.length) return;

    const live = new Map(all.filter(terminal => terminal.state === "live").map(terminal => [terminal.address, terminal]));
    // The core's label is the confirmation, even if the write was sent earlier.
    const pending = pins.filter(address => {
      if (typeof address !== "string" || !address) return false;
      const terminal = live.get(address);
      if (!terminal || terminal.labels?.["herdr.pinned"]) {
        this.restoringPins.delete(address);
        return !terminal;
      }
      if (!this.restoringPins.has(address)) {
        this.restoringPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length !== pins.length) localStorage.setItem("agents.pendingPins", JSON.stringify(pending));
  }

  togglePin(agent, cx) {
    const request = this.pendingPins.get(agent.address);
    this.writePin(agent.address, !(request?.visible ? request.pinned : agent.pinned), cx);
  }

  writePin(address, pinned, cx) {
    const request = { pinned, accepted: false, visible: true };
    this.pendingPins.set(address, request);
    this.hovered = null;
    cx.notify();
    // The feedback can expire while an older request still holds up this one.
    cx.timer.after(4000, cx => {
      if (this.pendingPins.get(address) !== request) return;
      request.visible = false;
      if (request.accepted) this.pendingPins.delete(address);
      cx.notify();
    });

    // Use the same core label as terminal.pin, with a result we can check.
    // Serialize clicks on one row so a slow pin cannot overwrite a newer unpin.
    if (this.writingPins.has(address)) return;
    this.writingPins.add(address);
    cx.spawn(async cx => {
      try {
        for (let next = this.pendingPins.get(address); next; next = this.pendingPins.get(address)) {
          let accepted = false;
          try {
            const result = await hc(["label", address, `herdr.pinned=${next.pinned ? "1" : ""}`]);
            accepted = result.code === 0;
          } catch {}
          if (this.pendingPins.get(address) !== next) continue;
          if (accepted && next.visible) next.accepted = true;
          else this.pendingPins.delete(address);
          cx.notify();
          break;
        }
      } finally {
        this.writingPins.delete(address);
      }
    });
  }

  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const status = a.status === "done" ? "idle" : a.status;
      const previous = this.changed[a.address];
      if ((previous?.s ?? previous?.status) === status) continue;
      this.changed[a.address] = { s: status, at: now };
      dirty = true;
    }
    if (!dirty) return;
    const addresses = new Set(list.map(a => a.address));
    for (const [address, entry] of Object.entries(this.changed)) {
      if (!addresses.has(address) && now - entry.at > 30 * 86400000) {
        delete this.changed[address];
      }
    }
    // A fold outlives its agent only as long as the agent's age record does.
    if (this.persist) {
      const choices = helperChoices();
      const stale = Object.keys(choices).filter(a => !addresses.has(a) && !(a in this.changed));
      if (stale.length) { for (const a of stale) delete choices[a]; saveHelperChoices(choices); }
    }
    if (this.persist) localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  beginName(a, cx, label) {
    if (this.edit) this.endName(this.edit, cx);
    this.hovered = null;
    const original = a.pane_name ?? '';
    // Keep the displayed title editable without turning it into a manual override on Enter.
    const initial = original || label || '';
    const input = InputState.new({ value:initial, placeholder:'Task name' });
    const edit = { address:a.address, pane:a.pane, original, initial, input };
    this.edit = edit;
    input.on('submit', (_e, cx) => this.endName(edit, cx, true));
    input.on('blur', (_e, cx) => this.endName(edit, cx, false, true));
    input.focus();
    input.set_selected_range({start:initial.length, end:initial.length});
    cx.notify();
  }

  endName(edit, cx, save = false, blurred = false) {
    // Blur can follow submit or a click on a different pencil.
    if (edit !== this.edit) return;
    this.edit = null;
    const name = save ? edit.input.value().trim() : edit.original;
    if (!blurred) edit.input.blur();
    edit.input.release();
    if (name !== edit.initial.trim() && name !== edit.original && agents().some(a => a.address === edit.address &&
        a.pane === edit.pane && (a.pane_name ?? '') === edit.original)) {
      run('pane.rename', {pane:edit.pane, name});
    }
    cx?.notify();
  }

  nameRow(t, a, project, full, indented, status) {
    const edit = this.edit;
    // Grouped rows already have a project heading. No focus, menu or hover
    // handlers from the normal agent row should surround the text field.
    return v_flex().id('task-name-'+a.address).flex_none().min_w(0).px(8).pb(4).pt(full ? 0 : 2)
      .track_focus(this.editFocus)
      .on_key_down((e, cx) => {
        if (e.key !== 'escape') return;
        cx.stop_propagation();
        this.endName(edit, cx);
      })
      .on_mouse_down_out((_e, cx) => this.endName(edit, cx))
      .when(full, el => el.child(h_flex().h(26).items_center().gap(5)
        .child(projectMark(a.space,a.space_name,t,14))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(project))
        .when(status !== 'idle', row => row.child(mark(t,status)))))
      .child(h_flex().ml(indented ? 14 : full ? 19 : 0).min_w(0).h(27).px(6).items_center()
        .border_1().border_color(t.accent).rounded(5).bg(t.background).cursor_text()
        .child(Input.new(edit.input).flex_1().min_w(0).h_full().text_size(12.5).text_color(t.foreground)));
  }

  row(t, a, { label, project, machine }, members, now, byPriority, folded, forced, indented = false, navIdx = -1, single = false, displayState = a.status) {
    const toggle = (_e, cx) => {
      cx.stop_propagation();
      saveHelperChoices({ ...helperChoices(), [a.address]: !folded });
      cx.notify();
    };
    const duration = age(Math.max(0, now - (a.since ?? this.changed[a.address].at)));
    const host = machine || (a.address.includes("/") ? a.address.split("/")[0] : null);
    const full = byPriority || a.pinned || single;
    if (this.edit?.address === a.address && this.edit.pane === a.pane)
      return this.nameRow(t, a, project, full, indented, displayState);
    const pic = full ? null : appIcon(a.program, 14, t);
    const title = full ? project || label : label;
    const named = !!a.pane_name || (label !== a.program?.name && !label.startsWith(a.program?.name+' · '));
    const showTask = full && named && label !== title;
    const shortcut = navShortcutHint(navIdx);
    const helperStatus = members.reduce((top, kid) => urgency(kid.status) > urgency(top) ? kid.status : top, null);
    const idleRow = displayState === 'idle' && !a.focused && this.hovered !== a.address;
    const tail = this.tails.get(a.address);
    const showTail = Boolean(tail) && (a.status === 'blocked' || a.status === 'done') && !a.focused;
    const detail = showTail && tail !== title && tail !== label ? tail : '';
    const metaTip = [project, label, a.program?.name, duration, host, shortcut, 'Right-click for project actions'].filter(Boolean).join(" · ");
    const tip = tail ? `${metaTip}\n${tail}` : metaTip;
    const topLine = h_flex().h(26).gap(5).w_full().min_w(0).items_center()
      .when(Boolean(pic), el => el.child(div().id(`agent-icon-${a.address}`).flex_none()
        .when(idleRow, icon => icon.opacity(0.58)).child(pic)
        .when(members.length > 0 && !forced, icon => icon.on_click(toggle))))
      .child(h_flex().flex_1().min_w(0).items_center().gap(5)
        .when(full, el => el.child(projectMark(a.space,a.space_name,t,14)))
        .child(div().min_w(0).max_w(200).truncate()
          .when(a.focused, el => el.font_medium())
          .text_color(idleRow ? readable(t.muted,t.chrome,t.foreground) : t.foreground).child(title))
        .when(full && !named && label !== title && displayState !== 'idle', el => el.child(div().min_w(0).truncate().text_size(11)
          .text_color(readable(t.muted,t.chrome,t.foreground)).child(label))))
      .when(Boolean(host) && full && (!this.compact || this.hovered !== a.address), el => el.child(div().max_w(this.compact ? 48 : 68).truncate().text_size(11)
        .text_color(readable(t.muted,t.chrome,t.foreground)).child(compactLabel(host,this.compact ? 7 : 10))))
      .when(members.length > 0, el => el.child(h_flex().id(`helper-fold-${a.address}`).w(24).justify_center().gap(2).flex_none().items_center()
        .text_size(11).text_color(folded ? statusTone(t, helperStatus) ?? t.dim : t.dim)
        .when(!forced, btn => btn.h(18).px(1).rounded(4).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(toggle).tooltip(folded ? "Show helpers" : "Hide helpers"))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11))
        .when(folded, btn => btn.child(String(members.length)))))
      .when(this.hovered === a.address, el => el.child(h_flex().w(40).flex_none().items_center()
        .child(h_flex().id('name-'+a.address).w(20).h(22).items_center().justify_center().rounded(4).cursor_pointer()
          .text_color(t.muted).hover(s => s.bg(t.selected).text_color(t.foreground))
          .tooltip('Name task').accessibility_label('Name task')
          .on_mouse_down('left', (_e,cx) => cx.stop_propagation())
          .on_click((_e,cx) => { cx.stop_propagation(); this.beginName(a, cx, label); })
          .child(svg('mods/workspace-chrome/square-pen.svg').size(13)))
        .child(h_flex().id(`pin-${a.address}`).w(20).h(22).items_center().justify_center().rounded(4).flex_none().text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(a.pinned ? "Unpin" : "Pin to the top")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.togglePin(a, cx);
          })
          .child(svg(`mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`).size(13)))))
      .when(!this.compact && this.hovered !== a.address, el => el.child(div().w(40).flex_none().text_right().text_size(11).text_color(readable(t.dim,t.chrome,t.foreground)).child(duration)))
      .when(displayState !== 'idle', el => el.child(mark(t, displayState, byPriority && !a.pinned)));
    const tint = rowTint(t, displayState, a.focused);
    const inner = v_flex().id(`agent-${a.address}`).px(8).rounded(7).min_w(0)
      .when(indented, el => el.flex_1()).when(!indented, el => el.flex_none())
      .when(!showTask && !detail, el => el.h(full ? 30 : 27).justify_center())
      .when(showTask || !!detail, el => el.py(1))
      .when(Boolean(tint), el => el.bg(tint))
      .hover(s => s.bg(t.hover)).cursor_pointer()
      .tooltip(tip)
      .on_hover((over, cx) => {
        if (over) {
          this.hovered = a.address;
          this.holdActive = a.status !== 'idle';
          this.tails.onHover(a, cx);
        } else if (this.hovered === a.address) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod:"sheet-side-plus",kind:"popup",width:250,props:{
          menu:"agent",space:a.space,pane:a.pane,address:a.address,machine:host,
        }});
      })
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .child(topLine)
      .when(showTask, el => el.child(tailPreviewLine(t,label,displayState).text_size(12).text_color(t.foreground)
        .when(!!detail,line => line.pb(1))))
      .when(!!detail, el => el.child(tailPreviewLine(t,detail,displayState)));
    if (!indented) return inner;
    return h_flex().flex_none().pl(14).py(0.5).items_stretch()
      .child(div().w(a.focused ? 2 : 1).mr(a.focused ? 3 : 4).flex_none().rounded(1).bg(guideColor(t, displayState, a.focused)))
      .child(inner);
  }

  subRow(t, parent, { terminal: k, status, lines }, shown, listed, byPriority) {
    const pic = appIcon(k.program, 12, t);
    const kind = k.program?.agent ? 'Agent' : k.program?.shell ? 'Shell' : 'Process';
    const info = [kind, k.name, k.program?.name, k.template, k.address, status, k.cwd].filter(Boolean).join(' · ');
    return h_flex().id(`helper-${parent}-${k.address}`).h(24).pl(28).pr(8).rounded(7).flex_none().items_center().text_size(11.5).tooltip(info)
      .when(k.address === shown, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
      .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))
      .children(lines.map(line => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(line), el => el.border_l(1.5).border_color(t.input))
        .when(line === "└" || line === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_color(k.address === shown ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(mark(t, status, byPriority));
  }

  sessionHeading(t, block, key, expanded, hint, now) {
    const count = block.members.length;
    const latest = Math.max(...block.members.map(({agent:a}) => a.since ?? this.changed[a.address].at));
    const title = [block.label,hint].filter(Boolean).join(' · ');
    return h_flex().id('sessions-'+key).h(26).px(8).gap(7).items_center()
      .flex_none().rounded(6).text_size(12).text_color(readable(t.muted,t.chrome,t.foreground))
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip((expanded ? 'Collapse ' : 'Expand ')+title)
      .on_click((_e,cx) => {
        if (expanded) this.expandedSessions.delete(key);
        else this.expandedSessions.add(key);
        cx.notify();
      })
      .child(projectMark(block.spaceId,block.label,t,14))
      .child(div().min_w(0).truncate().child(title))
      .child(div().flex_none().text_size(11).child(String(count)))
      .child(div().flex_1())
      .child(div().text_size(11).child(age(Math.max(0,now-latest))))
      .child(svg('mods/workspace-chrome/chevron-'+(expanded ? 'down' : 'right')+'.svg').size(12).flex_none());
  }

  rows(t, rail, cx, width, available = agents()) {
    this.compact = width < 225;
    this.editAt = -1;
    const rows = this.buildRows(t, rail, cx, available);
    // A closed pane or a hidden row must not keep the keyboard.
    if (this.edit && this.editAt < 0) this.endName(this.edit, null);
    return rows;
  }

  buildRows(t, rail, cx, available) {
    const all = connectedTerminals(terminals(),machines());
    if (this.persist) this.restorePins(all);
    const list = available.map(agent => {
      const request = this.pendingPins.get(agent.address);
      if (!request?.visible) return agent;
      if (request.accepted && agent.pinned === request.pinned) {
        this.pendingPins.delete(agent.address);
        return agent;
      }
      return { ...agent, pinned: request.pinned };
    });
    const listed = new Map(list.map(a => [a.address, a.status]));
    // A pinned child has its own top-level row. Don't show or count it again under its parent.
    const independent = new Set(list.filter(a => a.pinned).map(a => a.address));
    const families = new Map();
    for (const k of all) {
      if (!k.parent || k.state !== 'live' || independent.has(k.address)) continue;
      if (!families.has(k.parent)) families.set(k.parent, []);
      families.get(k.parent).push(k);
    }
    const tree = (parent, lead = []) => {
      const members = families.get(parent) ?? [];
      return members.flatMap((k, i) => {
        const last = i === members.length - 1;
        const status = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
        return [{ terminal: k, status, lines: [...lead, last ? "└" : "├"] }, ...tree(k.address, [...lead, last ? "" : "│"])];
      });
    };
    const helpers = new Map(list.map(a => [a.address, tree(a.address)]));
    const nested = new Set([...helpers.values()].flatMap(ks => ks.map(k => k.terminal.address)));
    const status = a => [a.status, ...helpers.get(a.address).map(k => k.status)]
      .reduce((top, next) => urgency(next) > urgency(top) ? next : top, null);
    const now = Date.now();
    this.track(list, now);
    this.tails.sync(list, cx);
    const top = list.filter(a => rail || a.pinned || !nested.has(a.address)).map(a => ({ agent: a, state: status(a) }));
    const byPriority = !groupedBySpace();
    if (byPriority) top.sort((a, b) => urgency(b.state) - urgency(a.state)
      || this.changed[b.agent.address].at - this.changed[a.agent.address].at
      || b.agent.seq - a.agent.seq);
    const activeOnly = !rail && activeOnlyOn();
    // A row stays under the pointer while opening an unseen completion.
    const shown = focused()?.agent;
    const keepIdle = a => this.edit?.address === a.address || a.pinned || a.focused
      || (a.status === 'idle' && this.holdActive && this.hovered === a.address)
      || (shown && helpers.get(a.address).some(k => k.terminal.address === shown));
    const visibleTop = activeOnly
      ? top.filter(({ agent: a, state }) => keepIdle(a) || (state && state !== "idle") || a.status !== "idle")
      : top;
    if (activeOnly && !visibleTop.length && top.length) {
      setAgentOrder(top.map(({ agent }) => agent.address));
      return [
        h_flex().id("agents-empty-active").h(30).px(10).gap(6).items_center().rounded(7).text_size(12).text_color(t.dim)
          .child("No active agents ·")
          .child(div().text_color(t.accent).cursor_pointer().hover(s => s.text_color(t.foreground))
            .on_click((_e, cx) => { toggleActiveOnly(); cx.notify(); }).child("Show all")),
      ];
    }

    const pinned = visibleTop.filter(item => item.agent.pinned);
    const rest = visibleTop.filter(item => !item.agent.pinned);

    const ordered = [...pinned, ...rest];
    const workspaces = spaces();
    const hints = spaceHints(workspaces);
    const titles = labelsFor(ordered.map(({ agent }) => agent), all, workspaces, hints);
    // A fixed cell centered in the rail: the rail is wider where window buttons sit above it.
    if (rail) {
      this.activeAt = -1;
      setAgentOrder(ordered.map(({ agent }) => agent.address));
      return ordered.map(({ agent: a }, i) => h_flex().flex_none().justify_center().child(h_flex().id(`agent-${a.address}`).w(36).h(26).px(1).gap(3)
        .rounded(6).flex_none().items_center().when(a.focused, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .tooltip([titles.get(a.address).machine,titles.get(a.address).project,titles.get(a.address).label,a.status].filter(Boolean).join(' · ')).on_click(() => run("pane.focus", { pane: a.pane }))
        .child(h_flex().flex_1().min_w(0).justify_end().child(appIcon(a.program, 15, t) ?? div().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1))))
        .child(mark(t, a.status, true))));
    }

    const rawGroups = pinned.length ? [{ id: "pinned", spaceId: null, label: "Pinned", members: pinned }] : [];
    for (const item of rest) {
      const { agent, state } = item;
      const section = state === 'idle' && keepIdle(agent) ? 'current' : state ?? 'idle';
      const id = byPriority ? `status-${section}` : `space-${agent.space}`;
      const group = rawGroups.find(g => g.id === id);
      if (group) group.members.push(item);
      else rawGroups.push({ id, spaceId: byPriority ? null : agent.space, label: byPriority ? sections[section] ?? "Current" : agent.space_name, members: [item], state: byPriority ? section : null });
    }
    const sorted = byPriority ? rawGroups.sort((a,b) => Number(a.state === 'idle') - Number(b.state === 'idle')) : orderSpaceGroups(rawGroups);
    // Keep the editor in its original group across live status changes. Use
    // fresh agent data and discard the snapshot when a row disappears.
    const previous = this.edit && this.groups;
    const current = previous && new Map(ordered.map(item => [item.agent.address,item]));
    const stable = previous && previous.reduce((n,g) => n + g.members.length, 0) === current.size
      && previous.every(g => g.members.every(({agent}) => {
        const live = current.get(agent.address)?.agent;
        return live && live.pane === agent.pane && live.space === agent.space;
      }));
    const groups = stable ? previous : sessionSections(sorted, keepIdle, byPriority, activeOnly);
    this.groups = groups;
    // Focusing a hidden session from Picker must reveal it once. Keep later
    // manual folds until focus actually changes.
    const focusedAddress = list.find(a => a.focused)?.address;
    if (focusedAddress && focusedAddress !== this.lastFocus) {
      const selected = groups.find(g => g.members.some(m => m.agent.address === focusedAddress));
      if (selected) this.folded.delete(selected.id);
    }
    this.lastFocus = focusedAddress;
    const navOrder = navigationOrder(groups, this.idleOpen, this.folded, this.expandedSessions);
    const navIndex = new Map(navOrder.map((addr, idx) => [addr, idx]));
    setAgentOrder(navOrder);
    this.activeAt = -1;
    let cursor = 0;

    const choices = helperChoices();
    return groups.flatMap(group => {
      const { id, spaceId, label, members, state, active, blocks, header:hasHeader = true } = group;
      const host = workspaces.find(w => w.id === spaceId)?.machine;
      const hint = [host && compactLabel(host,10),hints.get(spaceId)].filter(Boolean).join(' · ');
      const idle = state === 'idle';
      const open = sectionOpen(group, this.idleOpen, this.folded);
      const topState = members.reduce((top, m) => urgency(m.state) > urgency(top) ? m.state : top, null);
      const indentChild = hasHeader && !idle && !byPriority && id !== 'pinned';
      const children = [];
      const needsDivider = !byPriority && idle && cursor > 0;
      if (needsDivider) {
        children.push(groupDivider(t));
        cursor++;
      }
      if (hasHeader) {
        const groupMark = spaceGroupMark(spaceId, label, t);
        const isSpaceActive = indentChild && active;
        const headerHovered = this.hoveredGroup === id;
        const header = h_flex().id(`agent-section-${id}`).mt(needsDivider ? 0 : 6).h(24).px(8).gap(7).flex_none().items_center().text_size(11.5)
          .text_color(idle ? readable(t.muted,t.chrome,t.foreground) : isSpaceActive ? t.foreground : (statusTone(t, state) ?? t.muted))
          .when(Boolean(groupMark), el => el.child(groupMark))
          .child(div().min_w(0).font_medium().truncate().child(label))
          .when(!!hint, el => el.child(div().max_w(86).truncate().text_size(11).text_color(t.muted).child(hint)))
          .when(!!host, el => el.tooltip([host,label,hints.get(spaceId)].filter(Boolean).join(' · ')))
          .when(byPriority || !open || idle, el => el.child(div().text_color(readable(t.muted,t.chrome,t.foreground)).child(String(members.length))))
          .when(idle && !byPriority, el => el.tooltip('Idle sessions grouped by project'))
          .rounded(7).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_hover((over, cx) => {
            if (over) this.hoveredGroup = id;
            else if (this.hoveredGroup === id) this.hoveredGroup = null;
            cx.notify();
          })
          .on_click((_e, cx) => {
            if (idle) {
              this.idleOpen = !open;
              if (this.persist) localStorage.setItem("sheet.idle.open", String(this.idleOpen));
            } else if (open) this.folded.add(id);
            else this.folded.delete(id);
            cx.notify();
          })
          .child(div().flex_1())
          .when(!open && !byPriority && topState && topState !== "idle", el => el.child(mark(t, topState, true)))
          .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).text_color(t.dim).opacity(headerHovered ? 1 : 0.6));
        children.push(header);
        cursor++;
      }
      if (open) {
        for (const block of blocks) {
          const key = blockKey(block);
          if (key) {
            const expanded = this.expandedSessions.has(key);
            const host = workspaces.find(w => w.id === block.spaceId)?.machine;
            children.push(this.sessionHeading(t, block, key, expanded, [host,hints.get(block.spaceId)].filter(Boolean).join(' · '), now));
            cursor++;
            if (!expanded) continue;
          }
          for (const item of block.members) {
            const {agent:a, state:effective} = stable ? current.get(item.agent.address) : item;
            const kids = helpers.get(a.address);
            const forced = kids.some(k => k.status === 'blocked' || k.status === 'done' || k.terminal.address === shown);
            // Until the person chooses, the layout's option decides; a helper that needs you always shows.
            const folded = (choices[a.address] ?? layoutOptions().helpers === 'folded') && !forced;
            if (a.focused && this.activeAt < 0) this.activeAt = cursor;
            if (this.edit?.address === a.address && this.edit.pane === a.pane) this.editAt = cursor;
            children.push(this.row(t, a, titles.get(a.address), kids, now, byPriority, folded, forced,
              indentChild || block.kind === 'project', navIndex.get(a.address) ?? -1, block.kind === 'single', effective));
            cursor += 1;
            if (!folded && kids.length) {
              for (const k of kids) {
                children.push(this.subRow(t, a.address, k, shown, listed, byPriority));
                cursor += 1;
              }
            }
          }
        }
      }
      return children;
    });
  }
}
