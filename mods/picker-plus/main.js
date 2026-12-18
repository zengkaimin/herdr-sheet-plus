// Go to a tab. Drops from the Terminals layout's space chip (popup, at: "top"). Spaces with
// something that needs you come first, quiet spaces (no agent running)
// fold into "earlier". Type to filter, ↑/↓ and Enter to go, ctrl+d to close
// a tab, Esc to leave. Last rows: new work (a tab here, a space on this
// computer or on each connected machine).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { taskLabel, matches, spaceHints } from './tasks.js';
import { agents, spaces, panes, terminals, run, hc, theme, settings, props, closeOverlay, openOverlay, shared, checking } from "herdr";

import { projectMark } from './marks.js';

export default class Picker extends View {
  init(_props, cx) {
    this.filter = "";
    this.input = InputState.new({ placeholder: "Go to a tab, space or agent…" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value().trim();
      const rows = this.rows().filter(r => r.kind !== 'head');
      this.select(rows,0);
      cx.notify();
    });
    this.input.on('submit', (_e, cx) => this.go(this.selection(this.rows().filter(r => r.kind !== 'head')),cx));
    this.at = null;
    this.scroll = 0;
    this.showEarlier = false;
    this.machines = [];
    this.handle = cx.focus_handle();
    if (checking()) return;
    this.input.focus();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => m.state === "connected" && !m.temporary).map((m) => m.name);
      } catch {}
      cx.notify();
    });
  }

  // Streaming status changes can reorder results between a keystroke and Enter.
  // A missing selection must never turn into a different pane or a new tab.
  rowKey(row) {
    if (!row) return null;
    if (row.kind === 'ctx') return 'ctx:'+(row.pane ?? row.ctx.id);
    return row.kind+':'+(row.machine ?? '');
  }

  select(rows,index) {
    this.at = index;
    this.selectedKey = this.rowKey(rows[index]);
    return rows[index];
  }

  selection(rows) {
    if (!this.selectedKey) return this.select(rows,Math.max(0,rows.findIndex(r => r.here)));
    const index = rows.findIndex(r => this.rowKey(r) === this.selectedKey);
    if (index < 0) return undefined;
    return this.select(rows,index);
  }

  close() {
    closeOverlay(props().overlay);
  }

  rows() {
    const f = this.filter.trim().toLowerCase();
    const all = agents();
    const live = terminals().filter((x) => x.state === "live");
    const teamOf = (addrs) => {
      let n = 0;
      const walk = (a) => live.filter((x) => x.parent === a).forEach((k) => (n++, walk(k.address)));
      addrs.forEach(walk);
      return n;
    };
    const ps = panes();
    const recent = shared('sheet.recentPanes') ?? [];
    const recency = id => recent.includes(id) ? recent.indexOf(id) : Infinity;
    const byPane = new Map(all.map(a => [a.pane,a]));
    const byAddress = new Map(live.map(k => [k.address,k]));
    const workspaces = spaces(), hints = spaceHints(workspaces);
    const groups = workspaces.map(w => {
      const hint = hints.get(w.id);
      const ctxs = w.tabs.flatMap(ctx => {
        const targets = ps.filter(p => p.tab === ctx.id);
        return (targets.length ? targets : [null]).map(p => {
          const a = byPane.get(p?.pane);
          const name = taskLabel(w, ctx, p, a, byAddress.get(p?.terminal));
          const branch = p?.branch || w.branch;
          if (!matches(f, [w.name, hint, ctx.name, name, p?.name, a?.pane_name, a?.title, p?.title, branch, p?.program?.name, a?.program?.name, w.machine])) return null;
          return { w, ctx, pane:p?.pane, name, branch, status:a?.status ?? p?.status, here:p?.focused,
            program:p?.program?.name, team:a ? teamOf([a.address]) : 0, rank:recency(p?.pane) };
        }).filter(Boolean);
      });
      if (f) ctxs.sort((a,b) => a.rank-b.rank);
      return { w, ctxs, rank:Math.min(...ctxs.map(c => c.rank)) };
    }).filter(g => g.ctxs.length);
    const busy = groups.filter(g => f || (g.w.status && g.w.status !== 'idle') || g.w.active);
    const quiet = groups.filter(g => !busy.includes(g));
    busy.sort((a,b) => f ? Number(b.w.active)-Number(a.w.active) || a.rank-b.rank :
      Number(b.w.status === 'blocked')-Number(a.w.status === 'blocked') || a.rank-b.rank);
    const out = [];
    const add = (p) => {
      out.push({ kind: "head", w: p.w, hint:hints.get(p.w.id) });
      for (const c of p.ctxs) out.push({ kind: "ctx", ...c });
    };
    busy.forEach(add);
    if (quiet.length) {
      out.push({ kind: "earlier", count: quiet.length });
      if (this.showEarlier || f) quiet.forEach(add);
    }
    if (f) return out;
    out.push({ kind: "new" });
    out.push({ kind: "space", machine: null });
    for (const m of this.machines) out.push({ kind: "space", machine: m });
    return out;
  }

  go(r, cx) {
    if (!r) return;
    if (r.kind === "earlier") {
      this.selectedKey = this.rowKey(r);
      this.showEarlier = !this.showEarlier;
      this.input.focus();
      cx.notify();
      return;
    }
    this.close();
    if (r.kind === "ctx" && r.pane) run("pane.focus", { pane:r.pane });
    else if (r.kind === "ctx") run("tab.select", { id: r.ctx.id });
    else if (r.kind === "new") run("tab.new");
    else if (r.kind === "space") run("space.new", { machine: r.machine ?? "" });
  }

  glyph(t, st) {
    if (st === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    const color = st === "blocked" ? t.accent : (t[st] ?? t.dim);
    return div().w(12).flex_none().text_color(color).child(st === "idle" ? "○" : st ? "●" : "·");
  }

  render() {
    const t = theme();
    const rows = this.rows();
    const pickable = rows.filter((r) => r.kind !== "head");
    const sel = this.selection(pickable);
    this.at = Math.max(0,Math.min(this.at,pickable.length-1));
    // One continuous strip: each row (and the group title before it) at a fixed
    // y. Scrolling moves the strip only as far as it takes to keep the selected
    // row in view, so the arrows can't run the selection off the list.
    const H = { head: 29, earlier: 35, new: 36, ctx: 32, space: 32 };
    const tops = [];
    let y = 0;
    rows.forEach((r) => { tops.push(y); y += H[r.kind] ?? 32; });
    const total = y;
    const height = Math.min(320, this.listHeight ?? 320);
    const fixed = total > height;
    const maxScroll = Math.max(0, total - height);
    this.scroll = Math.max(0, Math.min(this.scroll, maxScroll));
    const si = rows.indexOf(sel);
    if (si >= 0) {
      if (tops[si] < this.scroll) this.scroll = tops[si];
      if (tops[si] + (H[sel.kind] ?? 32) > this.scroll + height) this.scroll = tops[si] + (H[sel.kind] ?? 32) - height;
    }
    const place = (el, i) =>
      fixed
        ? el.absolute().left(0).right(0).top(tops[i] - this.scroll).bottom(height - (tops[i] + (H[rows[i].kind] ?? 32) - this.scroll))
        : el;
    const visible = (i) => !fixed || (tops[i] + (H[rows[i].kind] ?? 32) > this.scroll && tops[i] < this.scroll + height);

    const row = (r) => {
      if (r.kind === "head") {
        const badge = projectMark(r.w.id,r.w.name,t);
        return h_flex()
          .px(10)
          .pt(10)
          .pb(3)
          .gap(8)
          .items_center()
          .text_size(11)
          .font_semibold()
          .text_color(t.muted)
          .child(badge)
          .child(div().min_w(0).truncate().child(r.w.name))
          .when(!!r.hint, el => el.child(div().max_w(160).truncate().text_size(11.5).text_color(t.muted).child(r.hint)));
      }
      if (r.kind === "earlier") {
        return h_flex()
          .id("pk-earlier")
          .mt(6)
          .px(10)
          .py(6)
          .border_t(1)
          .border_color(t.border)
          .text_size(12)
          .text_color(t.dim)
          .cursor_pointer()
          .when(r === sel, (el) => el.bg(t.hover).text_color(t.foreground))
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.go(r, cx))
          .child(`earlier: ${r.count} quiet space${r.count > 1 ? "s" : ""} ${this.showEarlier ? "▴" : "▾"}`);
      }
      const on = r === sel;
      if (r.kind === "new" || r.kind === "space") {
        const label = r.kind === "new" ? "new tab" : r.machine ? `new space on ${r.machine}` : "new space";
        return h_flex()
          .id(r.kind === "new" ? "pk-new" : `pk-space-${r.machine ?? "here"}`)
          .mx(4)
          .when(r.kind === "new", (el) => el.mt(4))
          .px(10)
          .h(32)
          .items_center()
          .rounded(7)
          .gap(8)
          .text_color(t.muted)
          .cursor_pointer()
          .when(on, (el) => el.bg(t.hover))
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.go(r))
          .child(div().w(12).child("+"))
          .child(label);
      }
      const who = [r.name === r.program || r.name.startsWith(r.program+' · ') ? null : r.program,
        ['main','master'].includes(r.branch) || r.name.startsWith(r.branch+' · ') ? null : r.branch].filter(Boolean).join(' · ');
      const here = r.here;
      return h_flex()
        .id(`pk-${r.pane ?? r.ctx.id}`)
        .mx(4)
        .px(10)
        .h(32)
        .rounded(7)
        .gap(9)
        .items_center()
        .cursor_pointer()
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.go(r))
        .child(this.glyph(t, r.status))
        .child(div().flex_1().truncate().text_color(t.foreground).when(here, (d) => d.font_semibold()).child(r.name))
        .when(r.status === "blocked", (el) => el.child(div().text_size(11).text_color(t.accent).child("waiting")))
        .when(r.status === "done", (el) => el.child(div().text_size(11).text_color(t.done).child("finished")))
        .child(div().max_w(130).truncate().text_size(11).text_color(t.muted).child([who,r.team ? '+'+r.team : ''].filter(Boolean).join('  ')));
    };

    return v_flex()
      .id("picker")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (!pickable.length) return;
        if (k === 'down') this.select(pickable,sel ? (this.at+1)%pickable.length : this.at);
        else if (k === 'up') this.select(pickable,(this.at+pickable.length-1)%pickable.length);
        else if (k === "d" && e.modifiers.control) {
          if (sel?.kind === "ctx") {
            this.close();
            run("tab.close", { id: sel.ctx.id });
          }
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(!sel && pickable.length ? "Selection changed · ↑ ↓ to choose" : "Go to…")).child(div().id("picker-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc")))
      .child(
        h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)),
      )
      .child(
        v_flex()
          .id("pk-list")
          .on_size_change((size, cx) => {
            this.listHeight = size.height / settings().zoom;
            cx.notify();
          })
          .h(Math.min(320, total || 40))
          .when(!rows.length, el => el.child(div().p(10).text_color(t.muted).child('No matching tasks · Esc to cancel')))
          .min_h(0)
          .mb(6)
          .when(fixed, (el) =>
            el.overflow_hidden().on_scroll_wheel((e, cx) => {
              this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, maxScroll));
              // The selection follows the wheel, so the next frame doesn't scroll back to it.
              while (this.at < pickable.length - 1 && tops[rows.indexOf(pickable[this.at])] < this.scroll) this.at++;
              while (this.at > 0 && tops[rows.indexOf(pickable[this.at])] + (H[pickable[this.at].kind] ?? 32) > this.scroll + height) this.at--;
              this.select(pickable,this.at);
              cx.notify();
            }))
          .children(rows.map((r, i) => (visible(i) ? place(row(r), i) : null)).filter(Boolean)),
      );
  }
}
