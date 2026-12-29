import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, settings, spaces, terminals, machines } from "herdr";
import { taskLabel, compactLabel } from './tasks.js';

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function programInk(theme, background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...theme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

export default class Pane extends View {
  init() { this.hovered = false; }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .tooltip(({ 'split-right':'Split right · ⌘D', 'split-down':'Split down · ⇧⌘D', zoom:'Zoom · ⇧⌘Enter', unzoom:'Restore · ⇧⌘Enter', close:'Close pane · ⇧⌘W' })[icon])
      .accessibility_label(command).cursor_pointer().p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }

  render() {
    const pane = props()?.pane;
    const all = panes();
    const p = all.find(p => p.pane === pane);
    if (!p) return div();
    const base = theme();
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;
    const space = spaces().find(s => s.tabs.some(tab => tab.id === p.tab));
    const tab = space?.tabs.find(tab => tab.id === p.tab);
    const terminal = p.program?.agent ? terminals().find(k => k.address === p.terminal) : null;
    const name = taskLabel(space,tab,p,null,terminal);
    const pic = icon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;
    const small = this.width < 530;
    const tiny = this.width < 365;
    const machine = space?.machine;
    const online = !machine || machines().some(m => m.name === machine && m.layout === 'ready');
    const location = [machine,p.cwd,p.branch].filter(Boolean).join(' · ');
    const directory = machine ? p.cwd?.split('/').filter(Boolean).pop() : folder(p.cwd);
    const context = [machine && compactLabel(machine,small ? 10 : 20),small && machine ? null : directory,
      p.branch && !name.startsWith(p.branch+' · ') && compactLabel(p.branch,22)].filter(Boolean).join(' · ');
    return h_flex()
      .id(`pane-head-${pane}`)
      .on_size_change((size,cx) => {this.width = size.width/settings().zoom;cx.notify();})
      .size_full()
      .px(tiny ? 5 : 12)
      .gap(tiny ? 4 : 7)
      .items_center()
      .when(!background, el => el.bg(t.background))
      .text_size(12.5)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))
      .child(div().flex_initial().min_w(0).truncate().tooltip([name,location].filter(Boolean).join('\n')).max_w(small ? 100 : 230).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))
      .when(p.zoomed, el => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center().rounded(6)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/pane/unzoom.svg").size(12))
        .when(!small,el=>el.child(`Zoomed · ${all.filter(o => o.tab === p.tab).length} panes`))))
      .child(div().flex_1().min_w(0).truncate().tooltip(location).text_color(machine ? t.muted : t.dim).child(context))
      .when(Boolean(p.terminal && p.scroll && p.scroll.from_bottom > 0), el => el.child(
        h_flex().id(`ph-bottom-${pane}`).flex_none().h(20).px(6).gap(4).items_center().rounded(6)
          .bg(t.hover).text_size(11).font_medium().text_color(t.foreground).cursor_pointer()
          .hover(s => s.bg(t.accent + "28").text_color(t.accent)).tooltip("Jump to bottom")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            run("terminal.scroll", { to: "bottom", terminal: p.terminal });
          })
          .child(svg("mods/sheet-pane-plus/arrow-down.svg").size(11))
          .when(!small,el=>el.child("Bottom")),
      ))
      .when(online && st === 'blocked' && !p.focused, el => el.child(div().size(6).flex_none().rounded_full().bg(t.accent).tooltip('Waiting for input')))
      .when(online, el => el.child(h_flex().w(tiny ? 44 : 92).gap(4).flex_none().items_center()
        .when(this.hovered && !tiny, el => el
          .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
          .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane })))
        .when(this.hovered,el=>el
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })))));
  }
}
