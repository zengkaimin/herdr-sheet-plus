import { View, div, svg, image } from "gpui-kit";
import { Button, h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { agents, terminals, focused, notify, spaces, panes, machines, checking, nextCommand, run, openOverlay, theme, window, shared, setShared, layout, settings } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";


import { taskLabel, nextAgent, remember, connectedSpaces, connectedAgents, withFocusedSpace } from './tasks.js';
const TAB_HEIGHT = 30;

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    if (!checking()) {
      cx.spawn(async (cx) => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === 'previousPane') {
            const tabs = new Set(connectedSpaces(spaces(),machines()).flatMap(s => s.tabs.map(t=>t.id)));
            const live = new Set(panes().filter(p => tabs.has(p.tab)).map(p => p.pane));
            const pane = (this.history ?? shared('sheet.recentPanes'))?.find(id => id !== focused()?.pane && live.has(id));
            if (pane) run('pane.focus', {pane});
            else notify({title:'No previous pane'});
          }
          if (cmd === 'nextWaiting' || cmd === 'nextDone') {
            const status = cmd === 'nextWaiting' ? 'blocked' : 'done';
            const live = connectedAgents(agents(),connectedSpaces(spaces(),machines()));
            const target = nextAgent(live, status, focused()?.terminal);
            if (target) run('pane.focus', {pane:target.pane});
            else notify({title: status === 'blocked' ? 'No other waiting agents' : 'No other finished agents'});
          }
          if (cmd === "toggleRepos") {
            const root = layout();
            const panel = findNode(root, "panel");
            const body = findNode(root, "panel-body");
            const on = panel && !panel.hidden && body?.active === "git-sweep";
            const space = withFocusedSpace(spaces(),focused()).find(p => p.active);
            this.choosePanel(space, on ? null : "git-sweep", cx);
            cx.notify();
          }
        }
      });
    }
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // The commands and a reset can both land before the next paint.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The first space follows the saved layout clicks. Only a space switch
  // restores a panel from the tab row's own store.
  syncPanel(space, panel, body, enabled, cx) {
    const now = shownPanel(panel, body);
    // GPUI can skip rendering a hidden panel altogether. Let Repos detect
    // the next reveal even when its last rendered frame was still visible.
    if (this.lastPanel === 'git-sweep' && now !== 'git-sweep' && !checking())
      setShared('sheet.reposHidden',true);
    this.lastPanel = now;
    if (!space || !panel) return;
    const stored = savedPanels()[space.id];
    const intent = shared('sheet.changesIntent');
    if (intent?.space === space.id && Date.now()-intent.at < 5000) {
      this.space = space.id;
      this.pending = null;
      setShared('sheet.changesIntent',null);
      if (now !== 'changes') this.showPanel('changes',cx);
      return;
    }
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const resume = shared('sheet.resumeSpace');
      const restoring = resume?.space === space.id && Date.now() - resume.at < 5000;
      if (restoring) setShared('sheet.resumeSpace',null);
      // Explicit machine switches restore the workspace. Ordinary repo jumps keep the list.
      if (switching && !restoring && now === "git-sweep") return;
      const want = enabled.includes(stored) || (restoring && stored === 'git-sweep') ? stored : null;
      if (restoring && want === 'git-sweep' && want === now)
        setShared('sheet.servicesIntent',{space:space.id,reset:true,at:Date.now()});
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    if (now === "git-sweep") return;
    // Keep choices for panels available in a different composition.
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  render(cx) {
    const t = theme();
    const focus = focused();
    const allSpaces = withFocusedSpace(spaces(),focus);
    const space = allSpaces.find(p => p.active);
    const state = space?.machine ? machines().find(m => m.name === space.machine)?.layout : 'ready';
    const online = state === 'ready';
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const current = focus?.pane;
    if (online && !checking() && current && this.history?.[0] !== current) {
      this.history = remember(this.history ?? shared('sheet.recentPanes'), current, new Set(allPanes.map(p => p.pane)));
      if (this.history[0] === current) {
        setShared('sheet.recentPanes', this.history);
        // Keep one return point per machine when a temporary disconnect removes
        // its panes from the ordinary Back history.
        const p = allPanes.find(p => p.pane === current);
        if (p && space?.tabs.some(t => t.id === p.tab)) {
          const key = JSON.stringify(space.machine ?? null);
          const last = shared('sheet.lastPanes') ?? {};
          if (last[key]?.pane !== current || last[key]?.space !== space.id || last[key]?.tab !== p.tab)
            setShared('sheet.lastPanes',{...last,[key]:{space:space.id,tab:p.tab,pane:current}});
        }
      }
    }
    const live = new Map(terminals().map(k => [k.address, k]));
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0) + 70;
    const iconWidths = (enabled.filter(panel => panel === "files" || panel === "changes").length + 1) * 32;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = side => svg(`mods/sheet-tabs-plus/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.focused) ?? allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = taskLabel(space, c, lead, null, live.get(lead?.terminal));
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const showClose = online && this.hoverTab === c.id && !squeeze && !this.pressed;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 9).gap(5).rounded_t(7).items_center().flex_none().text_size(12)
        .tooltip([space?.machine,name].filter(Boolean).join(' · '))
        .on_hover((over,cx) => {
          if (over) this.hoverTab = c.id;
          else if (this.hoverTab === c.id) this.hoverTab = null;
          cx.notify();
        })
        .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium()
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18)))))
        .when(!programSheet, el => el.hover(s => s.bg(t.hover)))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (online && e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (online && from && from !== c.id && shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });
          else if (from === c.id) run("tab.select", { id: c.id });
        })
        .when(online, el => el.on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); }))
        .when(!squeeze || Boolean(program?.icon), el => el.child(h_flex().size(16).flex_none().items_center().justify_center()
          .when(showClose, slot => slot.child(h_flex().id(`close-${c.id}`).size(16).items_center().justify_center().rounded(4)
            .cursor_pointer().text_color(programSheet ? closeInk : t.muted).hover(s => s.bg(t.selected).text_color(t.foreground))
            .accessibility_label('Close tab').tooltip('Close tab')
            .on_mouse_down('left',stop).on_mouse_up('left',stop)
            .on_click((_e,cx) => {cx.stop_propagation();run('tab.close',{id:c.id});})
            .child(svg('mods/pane/close.svg').size(12))))
          .when(!showClose && Boolean(program?.icon), slot => slot.opacity(c.active ? 1 : 0.7)
            .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14)))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(online && !squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(online && !squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(c.status === "blocked" ? t.accent : t.done)));
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .when(c.active && !compact, el => el.px(9))
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .child(tab)
        .when(c.active && !compact, el => el.child(foot("left").left(0)))
        .when(c.active && !compact, el => el.child(foot("right").right(0)));
    };
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    this.syncPanel(space, panel, body, enabled, cx);
    const reposSummary = shared("repos.summary");
    const reposDot = reposSummary?.errors ? t.ansi1 : (reposSummary?.dirty ?? 0) > 0
      ? t.working
      : (reposSummary?.ports ?? 0) > 0
        ? t.done
        : null;
    const reposTip = ['Repos',
      reposSummary?.at ? reposSummary.dirty+' repos with changes or sync issues · '+reposSummary.ports+' ports' : null,
      reposSummary?.errors ? reposSummary.errors+' failed' : null,
      reposSummary?.at ? 'Last scan '+new Date(reposSummary.at).toLocaleString() : null].filter(Boolean).join(' · ');
    const panelButton = (id, label, icon, dot = null, tip = null) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(label).when(!panelLabels || Boolean(tip), el => el.tooltip(tip ?? label))
        .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx))
        .cursor_pointer().child(svg(icon).size(15))
        .when(panelLabels, el => el.child(label))
        .when(!on && Boolean(dot), el => el.child(div().size(5).rounded_full().bg(dot).flex_none()));
    };
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
          .children(shown.map(item)))
        .when(shown.length > 0, el => el.child(Scrollbar.horizontal("tab-scroll").viewport_from_layout().absolute().top(6).left(0).right(0).h(9))))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .when(online, el => el.child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
        .when(!online,el => el.child(div().id('tab-disconnected').px(6).py(4).rounded(5).text_color(t.muted).text_size(11)
          .cursor_pointer().hover(s => s.bg(t.hover)).tooltip(space?.machine + ' · Manage machines')
          .on_click(()=>run('app.settings',{section:'machines'})).child(state === 'loading' ? 'Loading…' : 'Offline'))))
      .child(div().flex_1())
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/sheet-tabs-plus/files.svg")))
        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/sheet-tabs-plus/file-diff.svg")))
        .when(panelIcons, el => el.child(panelButton("git-sweep", "Repos", "mods/sheet-tabs-plus/repos.svg", reposDot, reposTip)))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
