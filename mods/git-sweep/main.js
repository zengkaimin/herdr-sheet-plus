// Seamless right-panel "Repos" mod (bare: true in Herdr 0.1.20 Sheet).
// Matches the native Files / Changes visual language and scans open spaces'
// git repos ONLY when the panel is revealed or refreshed (zero idle polling).

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, layout, panes, props, run, shared, spaces, theme } from "herdr";

const CONCURRENCY = 6;
const STRONG = {
  ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9",
  ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84",
};

function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  if (Array.isArray(node.children)) {
    for (const c of node.children) {
      const hit = findNode(c, id);
      if (hit) return hit;
    }
  }
  return null;
}

function isPanelVisible() {
  if (props()?.bare !== true) return true;
  const root = layout();
  const panel = findNode(root, "panel");
  const body = findNode(root, "panel-body");
  return Boolean(panel && !panel.hidden && body?.active === "git-sweep");
}

function isLightHex(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}/i.test(hex)) return false;
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5;
}

function spaceMark(spaceId, name, t) {
  const iconPath = (shared("space.icons") ?? {})[spaceId];
  if (iconPath) {
    const ring = isLightHex(t.background) ? "#00000018" : "#ffffff22";
    return div().relative().size(16).flex_none().rounded(4).overflow_hidden()
      .child(image(iconPath).size(16))
      .child(div().absolute().top(0).left(0).size(16).rounded(4).border(1).border_color(ring));
  }
  const color = (shared("space.colors") ?? {})[spaceId];
  const fill = STRONG[color] ?? STRONG.ansi6;
  const glyph = ([...(name || "?")][0] ?? "?").toUpperCase();
  return h_flex().size(16).flex_none().rounded(4).bg(fill).items_center().justify_center()
    .text_size(9).font_bold().text_color("#ffffff").child(glyph);
}

function liveCwd(space, allPanes) {
  const tabIds = new Set((space.tabs ?? []).map(t => t.id));
  return allPanes.find(p => tabIds.has(p.tab) && p.cwd)?.cwd || space.folder;
}

function parsePorcelain(stdout) {
  const lines = (stdout || "").split(/\r?\n/).filter(Boolean);
  let branch = "(detached)";
  let ahead = 0;
  let behind = 0;
  const files = [];

  for (const line of lines) {
    if (line.startsWith("## ")) {
      const rest = line.slice(3);
      const [headPart, trackPart] = rest.split("...");
      if (headPart.startsWith("No commits yet on ")) branch = headPart.slice("No commits yet on ".length).trim();
      else if (headPart.startsWith("HEAD")) branch = "(detached)";
      else branch = headPart.trim();
      if (trackPart) {
        const a = trackPart.match(/ahead (\d+)/);
        const b = trackPart.match(/behind (\d+)/);
        if (a) ahead = Number(a[1]);
        if (b) behind = Number(b[1]);
      }
      continue;
    }
    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    const path = line.slice(3).trim();
    const untracked = x === "?" && y === "?";
    const code = untracked ? "?" : (x !== " " ? x : y);
    files.push({ code, path, untracked });
  }

  const modified = files.filter(f => !f.untracked).length;
  const untracked = files.filter(f => f.untracked).length;
  const dirty = modified + untracked > 0;
  const needsAttention = dirty || ahead > 0 || behind > 0;
  return { branch, ahead, behind, files, modified, untracked, dirty, needsAttention };
}

export default class GitSweep extends View {
  init(_props, cx) {
    this.loading = false;
    this.items = [];
    this.expanded = new Set();
    this.showClean = true;
    this.hovered = null;
    this.wasVisible = false;
    if (!checking() && isPanelVisible()) {
      this.wasVisible = true;
      this.scan(cx);
    }
  }

  scan(cx) {
    if (this.loading || checking()) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const sp = spaces();
        const ps = panes();
        const targets = sp
          .map(s => ({ space: s, cwd: liveCwd(s, ps), machine: s.machine ?? null }))
          .filter(t => Boolean(t.cwd));

        const results = new Array(targets.length).fill(null);
        let idx = 0;
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, async () => {
          while (idx < targets.length) {
            const i = idx++;
            const { space, cwd, machine } = targets[i];
            try {
              const topRes = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on: machine });
              if (topRes.code !== 0) continue;
              const top = topRes.stdout.trim();
              const stRes = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-b"], { cwd: top, on: machine });
              if (stRes.code !== 0) continue;
              const parsed = parsePorcelain(stRes.stdout);
              results[i] = {
                key: JSON.stringify([machine, top]),
                top,
                machine,
                spaceId: space.id,
                spaceName: space.name,
                spaceNames: [space.name],
                ...parsed,
              };
            } catch {}
          }
        }));

        const dedup = new Map();
        for (const r of results) {
          if (!r) continue;
          const existing = dedup.get(r.key);
          if (existing) {
            if (!existing.spaceNames.includes(r.spaceName)) existing.spaceNames.push(r.spaceName);
          } else {
            dedup.set(r.key, r);
          }
        }

        const list = [...dedup.values()].sort((a, b) => {
          const score = x => (x.dirty ? 4 : 0) + (x.ahead > 0 ? 2 : 0) + (x.behind > 0 ? 1 : 0);
          return score(b) - score(a)
            || (b.files.length - a.files.length)
            || (b.ahead - a.ahead)
            || a.spaceName.localeCompare(b.spaceName);
        });

        this.items = list;
        if (this.expanded.size === 0) {
          const dirty = list.filter(x => x.dirty);
          if (dirty.length === 1) this.expanded.add(dirty[0].key);
        }
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  jumpTo(item, openChanges = false) {
    const overlayId = props()?.overlay;
    if (overlayId) closeOverlay(overlayId);
    run("space.select", { id: item.spaceId });
    if (openChanges) {
      run("layout.select", { stack: "panel-body", child: "changes" });
      run("layout.show", { id: "panel" });
    }
  }

  dirtyRow(item, activeSpaceId, t) {
    const isOpen = this.expanded.has(item.key);
    const isHovered = this.hovered === item.key;
    const isActive = item.spaceId === activeSpaceId;
    const showBranch = item.branch && item.branch !== "main" && item.branch !== "master";
    const shownFiles = item.files.slice(0, 12);
    const moreFiles = item.files.length - shownFiles.length;

    return v_flex()
      .id(`repo-${item.spaceId}`)
      .flex_none()
      .child(
        h_flex()
          .id(`repo-row-${item.spaceId}`)
          .h(30).px(6).gap(6).items_center().rounded(7).cursor_pointer()
          .when(isActive, el => el.bg(t.selected))
          .hover(s => s.bg(t.hover))
          .tooltip(`${item.spaceName} (${item.branch}) · click to switch`)
          .on_hover((over, cx) => {
            if (over) this.hovered = item.key;
            else if (this.hovered === item.key) this.hovered = null;
            cx.notify();
          })
          .on_click(() => this.jumpTo(item, false))
          .child(
            h_flex()
              .id(`repo-exp-${item.spaceId}`)
              .size(18).flex_none().items_center().justify_center().rounded(4)
              .text_color(t.dim)
              .when(item.files.length > 0, el => el
                .hover(s => s.bg(t.selected).text_color(t.foreground))
                .tooltip(isOpen ? "Hide files" : "Show changed files")
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  if (isOpen) this.expanded.delete(item.key);
                  else this.expanded.add(item.key);
                  cx.notify();
                })
                .child(svg(`mods/workspace-chrome/chevron-${isOpen ? "down" : "right"}.svg`).size(12)))
          )
          .child(spaceMark(item.spaceId, item.spaceName, t))
          .child(
            h_flex().flex_1().min_w(0).gap(5).items_center()
              .child(div().min_w(0).truncate().font_medium().text_size(12.5).text_color(t.foreground).child(item.spaceName))
              .when(showBranch, el => el.child(div().max_w(78).truncate().text_size(11).text_color(t.dim).child(item.branch)))
              .when(Boolean(item.machine), el => el.child(div().flex_none().text_size(10).text_color(t.dim).child(item.machine)))
          )
          .when(isHovered && item.dirty, el => el.child(
            h_flex()
              .id(`repo-diff-${item.spaceId}`)
              .h(20).px(6).flex_none().items_center().rounded(5)
              .bg(t.selected).text_size(11).font_medium().text_color(t.foreground)
              .hover(s => s.bg(t.accent + "28").text_color(t.accent))
              .tooltip("Open Changes diff")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.jumpTo(item, true);
              })
              .child("Diff")
          ))
          .when(!(isHovered && item.dirty), el => el.child(
            h_flex().gap(6).flex_none().items_center().text_size(11).font_medium()
              .when(item.modified > 0, row => row.child(div().text_color(t.blocked).child(`M${item.modified}`)))
              .when(item.untracked > 0, row => row.child(div().text_color(t.ansi2).child(`+${item.untracked}`)))
              .when(item.ahead > 0, row => row.child(div().text_color(t.accent).child(`↑${item.ahead}`)))
              .when(item.behind > 0, row => row.child(div().text_color(t.dim).child(`↓${item.behind}`)))
          ))
      )
      .when(isOpen && item.files.length > 0, el => el.child(
        v_flex().pl(24).pr(4).pb(4).gap(1)
          .children(shownFiles.map((f, i) => {
            const parts = f.path.split("/");
            const name = parts.pop();
            const dir = parts.length ? `${parts.join("/")}/` : "";
            const color = f.untracked || f.code === "A" ? t.ansi2 : f.code === "D" ? t.ansi1 : t.blocked;
            return h_flex()
              .id(`repo-f-${item.spaceId}-${i}`)
              .h(24).px(6).gap(6).items_center().rounded(6).cursor_pointer()
              .hover(s => s.bg(t.hover))
              .tooltip(`Open ${f.path} in Changes`)
              .on_click(() => this.jumpTo(item, true))
              .child(div().w(12).flex_none().text_size(11).font_medium().text_color(color).child(f.code))
              .child(
                h_flex().flex_1().min_w(0).text_size(12)
                  .when(Boolean(dir), row => row.child(div().min_w(0).truncate().text_color(t.dim).child(dir)))
                  .child(div().flex_none().max_w(180).truncate().text_color(t.muted).child(name))
              );
          }))
          .when(moreFiles > 0, box => box.child(
            h_flex()
              .id(`repo-more-${item.spaceId}`)
              .h(22).pl(24).items_center().rounded(6).cursor_pointer()
              .text_size(11).text_color(t.dim).hover(s => s.text_color(t.foreground))
              .on_click(() => this.jumpTo(item, true))
              .child(`+${moreFiles} more in Changes…`)
          ))
      ));
  }

  cleanRow(item, activeSpaceId, t) {
    const isActive = item.spaceId === activeSpaceId;
    const showBranch = item.branch && item.branch !== "main" && item.branch !== "master";
    return h_flex()
      .id(`repo-clean-${item.spaceId}`)
      .h(28).pl(24).pr(8).gap(7).flex_none().items_center().rounded(7).cursor_pointer()
      .when(isActive, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover))
      .tooltip(`${item.spaceName} (${item.branch}) · clean`)
      .on_click(() => this.jumpTo(item, false))
      .child(spaceMark(item.spaceId, item.spaceName, t))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(isActive ? t.foreground : t.muted).child(item.spaceName))
      .when(showBranch, el => el.child(div().max_w(72).truncate().text_size(11).text_color(t.dim).child(item.branch)))
      .child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(t.done).opacity(0.8));
  }

  render(cx) {
    const visible = isPanelVisible();
    if (visible && !this.wasVisible) {
      this.wasVisible = true;
      this.scan(cx);
    } else if (!visible && this.wasVisible) {
      this.wasVisible = false;
    }

    const t = theme();
    const bare = props()?.bare === true;
    const activeSpaceId = spaces().find(s => s.active)?.id ?? null;
    const attention = this.items.filter(x => x.needsAttention);
    const clean = this.items.filter(x => !x.needsAttention);
    const badgeText = this.loading
      ? "scanning"
      : attention.length > 0
        ? `${attention.length} dirty`
        : `${clean.length} clean`;

    return v_flex()
      .id("git-sweep")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .text_color(t.foreground)
      .text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(
        // Matches Herdr's native bare Files / Changes 32px header
        h_flex()
          .h(bare ? 32 : 40).flex_none().px(14).gap(8).items_center()
          .when(bare, el => el.text_size(12.5))
          .when(!bare, el => el.border_b(1).border_color(t.border))
          .child((bare ? div().font_medium() : div().font_semibold()).child("Repos"))
          .child(
            div().px(5).py(1).rounded(4).border_1().border_color(t.border)
              .text_size(10)
              .text_color(attention.length > 0 ? t.blocked : t.muted)
              .child(badgeText)
          )
          .child(div().flex_1())
          .child(
            h_flex()
              .id("repos-refresh")
              .size(22).flex_none().items_center().justify_center().rounded(5)
              .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Refresh all open repos")
              .on_click((_e, cx) => this.scan(cx))
              .child(
                this.loading
                  ? svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.accent).spin(900)
                  : svg("mods/git-sweep/rotate-ccw.svg").size(12)
              )
          )
      )
      .child(
        v_flex()
          .id("repos-list")
          .flex_1().min_h(0).p(6).gap(1)
          .overflow_y_scrollbar().mode("hover")
          .when(!this.loading && this.items.length === 0, el => el.child(
            div().p(10).text_size(12).text_color(t.dim).child("No Git repositories in open spaces.")
          ))
          .when(!this.loading && this.items.length > 0 && attention.length === 0, el => el.child(
            h_flex().mx(4).my(4).px(10).py(8).gap(8).rounded(7).bg(t.done + "14").items_center()
              .child(svg("mods/workspace-chrome/circle-check.svg").size(15).flex_none().text_color(t.done))
              .child(div().text_size(12).text_color(t.foreground).child(`All ${clean.length} repos clean & pushed`))
          ))
          .when(attention.length > 0, el => el.child(
            h_flex().h(24).px(8).items_center().justify_between().text_size(11).font_medium().text_color(t.dim)
              .child("Uncommitted / unpushed")
              .child(div().text_size(10.5).child(String(attention.length)))
          ))
          .children(attention.map(item => this.dirtyRow(item, activeSpaceId, t)))
          .when(clean.length > 0, el => el.child(
            v_flex().mt(attention.length > 0 ? 8 : 2).gap(1)
              .child(
                h_flex()
                  .id("repos-clean-toggle")
                  .h(24).px(6).gap(5).items_center().rounded(6).cursor_pointer()
                  .text_size(11).font_medium().text_color(t.dim)
                  .hover(s => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => { this.showClean = !this.showClean; cx.notify(); })
                  .child(svg(`mods/workspace-chrome/chevron-${this.showClean ? "down" : "right"}.svg`).size(11))
                  .child(`Clean (${clean.length})`)
              )
              .when(this.showClean, box => box.children(clean.map(item => this.cleanRow(item, activeSpaceId, t))))
          ))
      );
  }
}
