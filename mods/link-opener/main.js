// Inline image preview pane opened by Cmd/Ctrl-clicking an image path in a terminal.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, home, panes, props, run, theme, window } from "herdr";

function shortPath(p) {
  if (!p) return "";
  const h = home();
  return p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
}

function baseName(p) {
  return (p ?? "").replace(/\/+$/, "").split("/").pop() || "Preview";
}

export default class LinkPreview extends View {
  init() {
    this.size = { width: 520, height: 420 };
  }

  closePane() {
    const mine = panes().find(p => p.mod === "link-opener" && p.focused)
      ?? panes().find(p => p.mod === "link-opener");
    if (mine) run("pane.close", { pane: mine.pane });
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const file = p.file ?? "";
    const cached = p.cached ?? "";
    const mac = window()?.platform === "macos";
    const maxW = Math.max(120, Math.round((this.size?.width ?? 520) - 48));
    const maxH = Math.max(120, Math.round((this.size?.height ?? 420) - 88));

    const action = (id, label, onClick) => div()
      .id(id)
      .px(7)
      .py(3)
      .rounded(5)
      .text_size(11.5)
      .text_color(t.muted)
      .cursor_pointer()
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(label);

    return v_flex()
      .id("link-preview-root")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.size.width) > 4 || Math.abs(size.height - this.size.height) > 4) {
          this.size = size;
          cx.notify();
        }
      })
      .child(
        h_flex()
          .h(34)
          .px(12)
          .gap(8)
          .flex_none()
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).tooltip(shortPath(file)).child(baseName(file)))
          .when(Boolean(file && mac), el => el
            .child(action("lp-open", "Open", () => exec("open", [file])))
            .child(action("lp-reveal", "Finder", () => exec("open", ["-R", file]))))
          .child(
            div()
              .id("lp-close")
              .p(3)
              .rounded(4)
              .text_color(t.dim)
              .cursor_pointer()
              .hover(s => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Close preview")
              .on_click(() => this.closePane())
              .child(svg("mods/workspace-chrome/x.svg").size(13)),
          ),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .p(20)
          .items_center()
          .justify_center()
          .bg(t.chrome)
          .when(Boolean(cached), el => el.child(
            div()
              .p(6)
              .rounded(10)
              .bg(t.surface)
              .border_1()
              .border_color(t.border)
              .child(image(cached).max_w(maxW).max_h(maxH).rounded(6)),
          ))
          .when(!cached, el => el.child(div().text_size(12.5).text_color(t.dim).child("No image selected"))),
      );
  }
}
