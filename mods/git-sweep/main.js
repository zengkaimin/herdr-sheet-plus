// Seamless right-panel "Repos" mod (bare: true in Herdr 0.1.20 Sheet).
// Unified pixel-aligned layout matching Herdr's native Files / Changes drawers:
// - Running local dev server ports (4-layer filtered, Open in browser / graceful Stop)
// - Uncommitted & unpushed git repositories (expandable changed files + one-click Diff)
// - Collapsible Clean repositories section
// Zero background polling: scans only when revealed or refreshed.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, layout, panes, props, run, setShared, shared, spaces, theme } from "herdr";
import { openPortInBrowser, scanDevPorts, stopPortPids } from "./ports.js";

const CONCURRENCY = 6;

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

function luminance(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}/i.test(hex)) return 0;
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function contrastInk(fill, t) {
  const best = contrastRatio(fill, t.background) >= contrastRatio(fill, t.foreground) ? t.background : t.foreground;
  if (contrastRatio(fill, best) >= 3.2) return best;
  return luminance(fill) > 0.32 ? "#100f0f" : "#fffcf0";
}

function cleanDir(p) {
  return typeof p === "string" ? p.replace(/\/+$/, "") : "";
}

function spaceMark(spaceId, name, t) {
  const iconPath = (shared("space.icons") ?? {})[spaceId];
  if (iconPath) {
    const ring = typeof t.foreground === "string" && /^#[0-9a-f]{6}$/i.test(t.foreground)
      ? `${t.foreground}1c`
      : "#00000018";
    return div().relative().size(16).flex_none().rounded(4).overflow_hidden()
      .child(image(iconPath).size(16))
      .child(div().absolute().top(0).left(0).size(16).rounded(4).border(1).border_color(ring));
  }
  const color = (shared("space.colors") ?? {})[spaceId];
  const fill = (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) ? color : (t[color ?? "ansi6"] ?? t.ansi6);
  const glyph = ([...(name || "?")][0] ?? "?").toUpperCase();
  return h_flex().size(16).flex_none().rounded(4).bg(fill).items_center().justify_center()
    .text_size(9).font_bold().text_color(contrastInk(fill, t)).child(glyph);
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

function sectionHeader(t, label, count, rightEl = null) {
  return h_flex()
    .h(24).px(8).gap(6).flex_none().items_center()
    .text_size(11).font_medium().text_color(t.dim)
    .child(label)
    .when(count !== null && count !== undefined, el =>
      el.child(div().text_size(10.5).opacity(0.75).child(String(count)))
    )
    .child(div().flex_1())
    .when(Boolean(rightEl), el => el.child(rightEl));
}

function sectionDivider(t) {
  return div().mx(8).my(6).h(1).flex_none().bg(t.border).opacity(0.65);
}

export default class GitSweep extends View {
  init(_props, cx) {
    this.loading = false;
    this.items = [];
    this.ports = [];
    this.stopping = new Set();
    this.expanded = new Set();
    this.showClean = true;
    this.hovered = null;
    this.wasVisible = false;
    if (!checking() && isPanelVisible()) {
      this.wasVisible = true;
      this.scan(cx);
    }
  }

  buildLocalRoots(sp, ps, repoResults) {
    const seen = new Set();
    const roots = [];
    const add = (spaceId, spaceName, dir) => {
      const norm = cleanDir(dir);
      if (!norm) return;
      const k = `${spaceId}:${norm}`;
      if (seen.has(k)) return;
      seen.add(k);
      roots.push({ spaceId, spaceName, dir: norm });
    };
    for (const s of sp) {
      if (s.machine) continue;
      add(s.id, s.name, liveCwd(s, ps));
      add(s.id, s.name, s.folder);
    }
    for (const r of repoResults) {
      if (r && !r.machine && r.top) add(r.spaceId, r.spaceName, r.top);
    }
    return roots;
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
        const gitTask = Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, async () => {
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

        await gitTask;
        const localRoots = this.buildLocalRoots(sp, ps, results);
        const detectedPorts = await scanDevPorts(localRoots);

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
        this.ports = detectedPorts;
        this.publishSummary();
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

  publishSummary() {
    if (checking()) return;
    const dirty = this.items.filter(x => x.needsAttention).length;
    const ports = this.ports.length;
    const prev = shared("repos.summary");
    if (prev && prev.dirty === dirty && prev.ports === ports) return;
    setShared("repos.summary", { dirty, ports, at: Date.now() });
  }

  refreshPortsOnly(cx) {
    if (checking()) return;
    cx.spawn(async (cx) => {
      const roots = this.buildLocalRoots(spaces(), panes(), this.items);
      this.ports = await scanDevPorts(roots);
      cx.notify();
    });
  }

  stopPort(item, cx) {
    if (this.stopping.has(item.key)) return;
    this.stopping.add(item.key);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await stopPortPids(item.pids);
        await cx.sleep(450);
        const roots = this.buildLocalRoots(spaces(), panes(), this.items);
        this.ports = await scanDevPorts(roots);
        this.publishSummary();
      } finally {
        this.stopping.delete(item.key);
        cx.notify();
      }
    });
  }

  stopAllPorts(cx) {
    const pids = [...new Set(this.ports.flatMap(p => p.pids))];
    if (!pids.length) return;
    for (const p of this.ports) this.stopping.add(p.key);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await stopPortPids(pids);
        await cx.sleep(500);
        const roots = this.buildLocalRoots(spaces(), panes(), this.items);
        this.ports = await scanDevPorts(roots);
        this.publishSummary();
      } finally {
        this.stopping.clear();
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

  // All three row types align their 16x16 project icon at the exact same horizontal column:
  // pl(4) + 18px left indicator/chevron slot + gap(6) => icon starts at 28px inside list padding.
  portRow(item, t) {
    const isHovered = this.hovered === `port:${item.key}`;
    const isStopping = this.stopping.has(item.key);

    return h_flex()
      .id(`port-${item.spaceId}-${item.port}`)
      .h(29).pl(4).pr(8).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .tooltip(`${item.url} · ${item.framework} (${item.spaceName}) · click to open in browser`)
      .on_hover((over, cx) => {
        const k = `port:${item.key}`;
        if (over) this.hovered = k;
        else if (this.hovered === k) this.hovered = null;
        cx.notify();
      })
      .on_click(() => openPortInBrowser(item.url))
      .child(
        h_flex().size(18).flex_none().items_center().justify_center()
          .child(
            isStopping
              ? svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.dim).spin(900)
              : div().size(6).rounded_full().bg(t.done)
          )
      )
      .child(spaceMark(item.spaceId, item.spaceName, t))
      .child(
        h_flex().flex_1().min_w(0).gap(4).items_center()
          .child(div().w(44).flex_none().font_semibold().text_size(12).text_color(t.foreground).child(`:${item.port}`))
          .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(item.spaceName))
      )
      .when(!isHovered && !isStopping, el => el.child(
        div().flex_none().text_size(11).text_color(t.dim).child(item.framework)
      ))
      .when(isStopping, el => el.child(
        div().flex_none().text_size(11).text_color(t.dim).child("Stopping…")
      ))
      .when(isHovered && !isStopping, el => el.child(
        h_flex().gap(3).flex_none().items_center()
          .child(
            h_flex()
              .id(`port-open-${item.spaceId}-${item.port}`)
              .size(20).items_center().justify_center().rounded(5)
              .text_color(t.muted).hover(s => s.bg(t.selected).text_color(t.foreground))
              .tooltip(`Open ${item.url}`)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                openPortInBrowser(item.url);
              })
              .child(svg("mods/git-sweep/external-link.svg").size(12))
          )
          .child(
            h_flex()
              .id(`port-stop-${item.spaceId}-${item.port}`)
              .h(20).px(6).items_center().rounded(5)
              .bg(t.ansi1 + "1a").text_size(11).font_medium().text_color(t.ansi1)
              .hover(s => s.bg(t.ansi1 + "30"))
              .tooltip(`Stop ${item.framework} on :${item.port} (SIGTERM)`)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.stopPort(item, cx);
              })
              .child("Stop")
          )
      ));
  }

  dirtyRow(item, activeSpaceId, t) {
    const isOpen = this.expanded.has(item.key);
    const isHovered = this.hovered === `repo:${item.key}`;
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
          .h(29).pl(4).pr(8).gap(6).items_center().rounded(7).cursor_pointer()
          .when(isActive, el => el.bg(t.selected))
          .hover(s => s.bg(t.hover))
          .tooltip(`${item.spaceName} (${item.branch}) · click to switch`)
          .on_hover((over, cx) => {
            const k = `repo:${item.key}`;
            if (over) this.hovered = k;
            else if (this.hovered === k) this.hovered = null;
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
              .when(showBranch, el => el.child(div().max_w(72).truncate().text_size(11).text_color(t.dim).child(item.branch)))
              .when(Boolean(item.machine), el => el.child(div().flex_none().text_size(10).text_color(t.dim).child(item.machine)))
          )
          .when(isHovered && item.dirty, el => el.child(
            h_flex()
              .id(`repo-diff-${item.spaceId}`)
              .h(20).px(6).flex_none().items_center().rounded(5)
              .bg(t.selected).text_size(11).font_medium().text_color(t.foreground)
              .hover(s => s.bg(t.accent + "26").text_color(t.accent))
              .tooltip("Open Changes diff")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.jumpTo(item, true);
              })
              .child("Diff")
          ))
          .when(!(isHovered && item.dirty), el => el.child(
            h_flex().gap(6).flex_none().items_center().text_size(11).font_medium()
              .when(item.modified > 0, row => row.child(div().text_color(t.working).child(`M${item.modified}`)))
              .when(item.untracked > 0, row => row.child(div().text_color(t.ansi2).child(`+${item.untracked}`)))
              .when(item.ahead > 0, row => row.child(div().text_color(t.accent).child(`↑${item.ahead}`)))
              .when(item.behind > 0, row => row.child(div().text_color(t.dim).child(`↓${item.behind}`)))
          ))
      )
      .when(isOpen && item.files.length > 0, el => el.child(
        h_flex().pl(13).pr(4).pb(4).items_stretch()
          .child(div().w(1).mr(10).flex_none().bg(t.border).opacity(0.75))
          .child(
            v_flex().flex_1().min_w(0).gap(1)
              .children(shownFiles.map((f, i) => {
                const parts = f.path.split("/");
                const name = parts.pop();
                const dir = parts.length ? `${parts.join("/")}/` : "";
                const color = f.untracked || f.code === "A" ? t.ansi2 : f.code === "D" ? t.ansi1 : t.working;
                return h_flex()
                  .id(`repo-f-${item.spaceId}-${i}`)
                  .h(23).px(6).gap(6).items_center().rounded(6).cursor_pointer()
                  .hover(s => s.bg(t.hover))
                  .tooltip(`Open ${f.path} in Changes`)
                  .on_click(() => this.jumpTo(item, true))
                  .child(div().w(12).flex_none().text_size(11).font_medium().text_color(color).child(f.code))
                  .child(
                    h_flex().flex_1().min_w(0).text_size(11.5)
                      .when(Boolean(dir), row => row.child(div().min_w(0).truncate().text_color(t.dim).child(dir)))
                      .child(div().flex_none().max_w(170).truncate().text_color(t.muted).child(name))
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
          )
      ));
  }

  cleanRow(item, activeSpaceId, t) {
    const isActive = item.spaceId === activeSpaceId;
    const showBranch = item.branch && item.branch !== "main" && item.branch !== "master";
    return h_flex()
      .id(`repo-clean-${item.spaceId}`)
      .h(28).pl(28).pr(8).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
      .when(isActive, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover))
      .tooltip(`${item.spaceName} (${item.branch}) · clean`)
      .on_click(() => this.jumpTo(item, false))
      .child(spaceMark(item.spaceId, item.spaceName, t))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(isActive ? t.foreground : t.muted).child(item.spaceName))
      .when(showBranch, el => el.child(div().max_w(72).truncate().text_size(11).text_color(t.dim).child(item.branch)))
      .child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(t.done).opacity(0.75));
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
    const repoBadge = this.loading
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
          .h(bare ? 32 : 40).flex_none().px(14).gap(6).items_center()
          .when(bare, el => el.text_size(12.5))
          .when(!bare, el => el.border_b(1).border_color(t.border))
          .child((bare ? div().font_medium() : div().font_semibold()).child("Repos"))
          .child(
            div().px(5).py(1).rounded(4).border_1().border_color(t.border)
              .text_size(10)
              .text_color(attention.length > 0 ? t.working : t.muted)
              .child(repoBadge)
          )
          .when(this.ports.length > 0, el => el.child(
            h_flex().px(5).py(1).gap(4).items_center().rounded(4).border_1().border_color(t.border)
              .text_size(10).text_color(t.muted)
              .child(div().size(5).rounded_full().bg(t.done))
              .child(`${this.ports.length} ${this.ports.length === 1 ? "port" : "ports"}`)
          ))
          .child(div().flex_1())
          .child(
            h_flex()
              .id("repos-refresh")
              .size(22).flex_none().items_center().justify_center().rounded(5)
              .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Refresh repos & ports")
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
          .flex_1().min_h(0).px(6).pb(10).pt(6).gap(1)
          .overflow_y_scrollbar().mode("hover")
          // 1. Live Dev Server Ports (shown only when >= 1 local dev server is listening)
          .when(this.ports.length > 0, el => el
            .child(sectionHeader(
              t,
              "Running ports",
              this.ports.length,
              this.ports.length >= 2
                ? div().id("ports-stop-all").px(5).py(1).rounded(4).cursor_pointer()
                    .text_size(10.5).text_color(t.dim)
                    .hover(s => s.bg(t.ansi1 + "1a").text_color(t.ansi1))
                    .tooltip("Stop all listed dev servers (SIGTERM)")
                    .on_click((_e, cx) => this.stopAllPorts(cx))
                    .child("Stop all")
                : null
            ))
            .children(this.ports.map(p => this.portRow(p, t)))
            .when(this.items.length > 0, box => box.child(sectionDivider(t)))
          )
          // 2. Empty state
          .when(!this.loading && this.items.length === 0 && this.ports.length === 0, el => el.child(
            div().p(10).text_size(12).text_color(t.dim).child("No Git repositories in open spaces.")
          ))
          // 3. All clean banner
          .when(!this.loading && this.items.length > 0 && attention.length === 0, el => el.child(
            h_flex().mx(6).my(4).px(10).py(8).gap(8).rounded(7).bg(t.done + "14").items_center()
              .child(svg("mods/workspace-chrome/circle-check.svg").size(15).flex_none().text_color(t.done))
              .child(div().text_size(12).text_color(t.foreground).child(`All ${clean.length} repos clean & pushed`))
          ))
          // 4. Needs commit / push
          .when(attention.length > 0, el => el
            .child(sectionHeader(t, "Needs commit", attention.length))
            .children(attention.map(item => this.dirtyRow(item, activeSpaceId, t)))
          )
          // 5. Clean repos (collapsible, icons vertically locked to the same 28px rail)
          .when(clean.length > 0, el => el
            .when(attention.length > 0, box => box.child(sectionDivider(t)))
            .child(
              h_flex()
                .id("repos-clean-toggle")
                .h(24).pl(4).pr(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
                .text_size(11).font_medium().text_color(t.dim)
                .hover(s => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => { this.showClean = !this.showClean; cx.notify(); })
                .child(
                  h_flex().size(18).flex_none().items_center().justify_center()
                    .child(svg(`mods/workspace-chrome/chevron-${this.showClean ? "down" : "right"}.svg`).size(12))
                )
                .child("Clean")
                .child(div().text_size(10.5).opacity(0.75).child(String(clean.length)))
            )
            .when(this.showClean, box => box.children(clean.map(item => this.cleanRow(item, activeSpaceId, t))))
          )
      );
  }
}
