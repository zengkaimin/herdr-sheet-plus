import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, checking, focused, keys, layout, machines, nextCommand, openOverlay, props, run, setBadge, setWindowTitle, spaces, theme, updates, window } from "herdr";
import { connectedAgents, connectedSpaces, withFocusedSpace } from './tasks.js';
import { readable } from './marks.js';
import { AgentList, groupedBySpace } from "./agents.js";
import { activeFilterPill, statusCounts } from "./agent-ui.js";
import { SidebarMenu, formatShortcut, icon } from "./menus.js";
import { SpaceList } from "./spaces.js";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, sidebarMode, rememberWidth, toggleSidebar } from "./sidebar.js";

export default class SheetSide extends View {
  init(_props, cx) {
    const options = props();
    if (options?.menu) { this.menu = new SidebarMenu(options, cx); return; }
    this.part = options?.part ?? "spaces";
    const persist = !checking();
    if (this.part === "spaces") {
      this.spaces = new SpaceList(cx, persist);
      this.scroll = ScrollHandle.new();
      this.lastTitle = undefined;
      if (persist) {
        cx.spawn(async (cx) => {
          for (;;) {
            const cmd = await nextCommand();
            if (cmd === "iconAction") this.spaces.consumeIconAction(cx);
          }
        });
      }
    } else if (this.part === "agents") {
      this.agents = new AgentList(cx, persist);
      this.agentScroll = ScrollHandle.new();
      this.lastBadge = undefined;
      this.revealedAgent = undefined;

    }
  }

  button(t, id, glyph, label, action) {
    return h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(7)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(icon(glyph, 15));
  }

  search(t, mac, width) {
    const hint = formatShortcut(keys().find(k => k.action === "mod.open" && k.args?.name === "picker-plus")?.keys, mac) || (mac ? "⌘P" : "Ctrl+P");
    return h_flex().id("sheet-search").h(28).flex_1().min_w(0).items_center().px(9).gap(8).rounded(7)
      .bg(t.hover).text_color(readable(t.muted,t.hover,t.foreground)).hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run("mod.open", {name:"picker-plus"})).tooltip("Find a task · Commands ⇧⌘P")
      .child(svg("mods/workspace-chrome/search.svg").size(15).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(width < 210 ? "Search" : "Find project or task"))
      .when(Boolean(hint) && width >= 210, el => el.child(div().flex_none().px(4).rounded(4).bg(t.chrome).text_size(11).child(hint)));
  }

  top(t, narrow, mac, width) {
    const label = narrow ? "Expand sidebar" : sidebarMode() === "hide" ? "Hide sidebar" : "Fold sidebar";
    const toggle = this.button(t, "sheet-sidebar-toggle", "sidebar", label,
      toggleSidebar);
    const hasLights = mac && !window()?.fullscreen;
    if (narrow) {
      // The bottom expand button stays clear of the native title bar at any zoom.
      const rail = h_flex().size_full().justify_center();
      return hasLights && window()?.titlebar === "none" ? rail : rail.pt(11).items_center().child(toggle);
    }

    // The window buttons take this row's left side, so the search field sits under them.
    // Center the controls with the 30px tab strip.
    if (hasLights) return h_flex().size_full().pt(16).pr(8).items_center().justify_end().child(toggle);
    return h_flex().size_full().pt(16).pl(10).pr(8).gap(3).items_center().child(this.search(t, mac, width)).child(toggle);
  }

  heading(t, title) {
    return h_flex().h(30).flex_none().px(8).items_center().justify_between()
      .text_size(12).font_semibold().text_color(t.foreground).child(title);
  }

  footer(t, narrow) {
    const machine = withFocusedSpace(spaces(),focused()).find(s => s.active)?.machine ?? null;
    const label = machine ?? "This computer";
    const openMachines = () => openOverlay({ mod: "sheet-side-plus", kind: "popup", width: 268, height: 320,
      props: { menu: "machines" } });
    const settings = this.button(t, "sheet-settings", "settings", "Settings", () => run("app.settings"))
      .relative().when(Boolean(updates().app.ready), el => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent)));
    if (narrow) return h_flex().size_full().items_center().justify_center()
      .child(this.button(t, "sheet-machines", machine ? "server" : "monitor", label, openMachines).w(22))
      .child(settings.w(22));

    // A hairline like the one over Agents: a long list ends here instead of running into the footer.
    return h_flex().size_full().px(8).items_center().justify_between().border_t(1).border_color(t.border)
      .child(h_flex().id("sheet-machines").h(28).min_w(0).px(8).gap(9).items_center().rounded(7)
        .text_size(12.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_click(openMachines)
        .child(icon(machine ? "server" : "monitor", 15))
        .child(div().min_w(0).truncate().child(label)).child(icon("chevron-down", 13)))
      .child(settings);
  }

  revealSpace() {
    if (this.spaces.activeAt >= 0) this.scroll.scroll_to_item(this.spaces.activeAt);
  }

  cancelSpaceDrag(cx) {
    if (this.spaces.pressed === null) return;
    this.spaces.pressed = this.spaces.over = null;
    cx.notify();
  }

  spaceList(t, narrow, mac, width, cx) {
    const searchRow = mac && !narrow && !window()?.fullscreen;
    const allSpaces = withFocusedSpace(spaces(),focused());
    const slots = machines();
    if (!checking()) this.spaces.syncMachines(slots,cx);
    const online = connectedSpaces(allSpaces,slots);
    const current = allSpaces.find(s => s.active);
    const available = !current || online.includes(current);
    if (!checking()) {
      const nextTitle = current ? [current.machine,current.name,available ? current.branch : 'Disconnected'].filter(Boolean).join(' · ') : null;
      if (nextTitle !== this.lastTitle) {
        this.lastTitle = nextTitle;
        setWindowTitle(nextTitle);
      }
    }
    const spaceRows = this.spaces.rows(t, narrow, allSpaces, width);
    const active = current?.id;
    if (active !== this.revealed || this.spaces.activeAt !== this.revealedAt || this.narrow !== narrow) {
      this.revealed = active;
      this.revealedAt = this.spaces.activeAt;
      this.narrow = narrow;
      this.revealSpace();
    }
    return v_flex().size_full().min_h(0).text_size(13)
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.cancelSpaceDrag(cx);
      })
      .when(searchRow, el => el.child(h_flex().flex_none().px(8).child(this.search(t, mac, width))))
      .child(this.heading(t, narrow ? "" : h_flex().gap(6).items_center()
          .child("Spaces")
          .when(online.length > 0, el => el.child(div().text_color(readable(t.muted,t.chrome,t.foreground)).child(String(online.length)))))
        .mt(1).mx(narrow ? 0 : 8)
        .when(narrow, el => el.justify_center().px(0))
        .when(available, el => el.child(this.button(t, "sheet-new-space", "plus", "New space on " + (current?.machine || "this computer"), () => run("space.new")))))
      .child(v_flex().id("sheet-spaces").flex_1().min_h(0).px(narrow ? 0 : 8).pb(6)
        .overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .on_size_change((_size, cx) => {
          if (this.spaces.activeAt < 0) return;
          this.revealSpace();
          cx.notify();
        })
        .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx))
        .children(spaceRows));
  }

  agentList(t, narrow, cx, width) {
    const live = () => connectedAgents(agents(),connectedSpaces(spaces(),machines()));
    const list = live();
    const actionable = list.filter(a => a.status === 'blocked' || a.status === 'done');
    const showCounts = width >= 260 && actionable.length > 0;
    if (!checking()) {
      const badge = actionable.length ? String(actionable.length) : null;
      if (badge !== this.lastBadge) {
        this.lastBadge = badge;
        setBadge(badge);
      }
    }
    const grouped = groupedBySpace();
    const sort = this.button(t, "sheet-agent-sort", grouped ? "layers" : "mods/sheet-side-plus/sort.svg",
      `Sort agents: ${grouped ? "Grouped by space" : "Priority"}`,
      () => openOverlay({ mod: "agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }));
    const rows = this.agents.rows(t, narrow, cx, width, list);
    const focusedAgent = list.find(a => a.focused)?.address ?? null;
    // Background status changes must not move a manually scrolled list.
    const {edit, editAt} = this.agents;
    if (edit) {
      if (edit.revealedAt !== editAt) this.agentScroll.scroll_to_item(editAt);
      edit.revealedAt = editAt;
    } else if (!narrow && focusedAgent !== this.revealedAgent && this.agents.activeAt >= 0 && !this.agents.hovered) {
      this.agentScroll.scroll_to_item(Math.max(0, this.agents.activeAt - 1));
    }
    this.revealedAgent = focusedAgent;
    return v_flex().size_full().min_h(0).text_size(13)
      .when(!narrow, el => el.child(this.heading(t, 'Agents').mx(8).mt(5)
        .child(h_flex().items_center().gap(4)
          .when(showCounts, el => el.child(statusCounts(t,actionable,'agents',live)))
          .child(activeFilterPill(t,list,showCounts,width < 200)).child(sort))))
      .when(!narrow && list.length === 0, el => el.child(div().px(16).text_size(12).line_height("18px").text_color(t.dim)
        .tooltip("Older versions and agents inside tmux may not report it.")
        .child(agents().length ? "No agents on connected machines." : "Agents show up here once they report their status.")))
      .child(v_flex().id("sheet-agents").flex_1().min_h(0).when(!narrow, el => el.pl(8).pr(12)).pb(6)
        .overflow_y_scrollbar().mode("hover").track_scroll(this.agentScroll)
        .children(rows))
      .when(narrow, el => el.child(h_flex().h(28).flex_none().items_center().justify_center()
        .child(div().id("sheet-agents-expand").text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Expand sidebar")
          .on_click(toggleSidebar).child("»"))));
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.menu.render(t);
    const root = layout();
    const node = findNode(root, SIDEBAR.id);
    const width = node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = !expanded(width);
    if (this.part === "top") rememberWidth(root, node);
    switch (this.part) {
      case "top": return this.top(t, narrow, window()?.platform === "macos", width);
      case "foot": return this.footer(t, narrow);
      case "agents": return this.agents ? this.agentList(t, narrow, cx, width) : div().size_full();
      default: return this.spaces ? this.spaceList(t, narrow, window()?.platform === "macos", width, cx) : div().size_full();
    }
  }
}
