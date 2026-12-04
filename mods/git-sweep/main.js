// Standalone on-demand Git Sweep dialog: scans every open Space's git repo
// ONLY when opened (zero background polling) so you never forget uncommitted
// edits or unpushed commits across parallel projects.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, panes, props, run, shared, spaces, theme } from "herdr";

const CONCURRENCY = 6;
const STRONG = {
  ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9",
  ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84",
};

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
    const ring = isLightHex(t.surface) ? "#00000018" : "#ffffff22";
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
  let hasUpstream = false;
  const files = [];

  for (const line of lines) {
    if (line.startsWith("## ")) {
      const rest = line.slice(3);
      const [headPart, trackPart] = rest.split("...");
      if (headPart.startsWith("No commits yet on ")) {
        branch = headPart.slice("No commits yet on ".length).trim();
      } else if (headPart.startsWith("HEAD")) {
        branch = "(detached)";
      } else {
        branch = headPart.trim();
      }
      if (trackPart) {
        hasUpstream = true;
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
    const staged = !untracked && x !== " ";
    const unstaged = !untracked && y !== " ";
    const code = untracked ? "?" : (x !== " " ? x : y);
    files.push({ code, path, untracked, staged, unstaged });
  }

  const modified = files.filter(f => !f.untracked).length;
  const untracked = files.filter(f => f.untracked).length;
  const dirty = modified + untracked > 0;
  const needsAttention = dirty || ahead > 0 || behind > 0;
  return { branch, ahead, behind, hasUpstream, files, modified, untracked, dirty, needsAttention };
}

function pill(text, fg, bg) {
  return h_flex().h(18).px(5).flex_none().items_center().rounded(4)
    .bg(bg).text_color(fg).text_size(10.5).font_semibold().child(text);
}

export default class GitSweep extends View {
  init(_props, cx) {
    this.loading = false;
    this.items = [];
    this.nonGitCount = 0;
    this.expanded = new Set();
    this.showClean = false;
    this.scannedAt = null;
    if (!checking()) this.scan(cx);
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
              if (topRes.code !== 0) { results[i] = { nonGit: true }; continue; }
              const top = topRes.stdout.trim();
              const stRes = await exec("git", ["status", "--porcelain=v1", "-b"], { cwd: top, on: machine });
              if (stRes.code !== 0) { results[i] = { nonGit: true }; continue; }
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
            } catch {
              results[i] = { nonGit: true };
            }
          }
        }));

        const dedup = new Map();
        let nonGit = 0;
        for (const r of results) {
          if (!r || r.nonGit) { nonGit++; continue; }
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
        this.nonGitCount = nonGit;
        this.scannedAt = Date.now();

        // Auto-expand changed files when only 1-2 repos have uncommitted files.
        const dirtyItems = list.filter(x => x.dirty);
        if (this.expanded.size === 0 && dirtyItems.length > 0 && dirtyItems.length <= 2) {
          for (const d of dirtyItems) this.expanded.add(d.key);
        }
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  jumpTo(item, openChanges = false) {
    this.close();
    run("space.select", { id: item.spaceId });
    if (openChanges) {
      run("layout.select", { stack: "panel-body", child: "changes" });
      run("layout.show", { id: "panel" });
    }
  }

  repoCard(item, t) {
    const isOpen = this.expanded.has(item.key);
    const title = item.spaceNames.length > 1
      ? `${item.spaceName} (+${item.spaceNames.length - 1})`
      : item.spaceName;
    const shownFiles = item.files.slice(0, 10);
    const moreFiles = item.files.length - shownFiles.length;

    return v_flex()
      .id(`sweep-${item.spaceId}`)
      .flex_none()
      .rounded(8)
      .bg(t.raised)
      .border(1)
      .border_color(t.border)
      .overflow_hidden()
      .child(
        h_flex()
          .id(`sweep-row-${item.spaceId}`)
          .min_h(38)
          .px(10)
          .py(7)
          .gap(8)
          .items_center()
          .cursor_pointer()
          .hover(s => s.bg(t.hover))
          .tooltip(`Jump to ${item.spaceName}`)
          .on_click(() => this.jumpTo(item, false))
          .child(spaceMark(item.spaceId, item.spaceName, t))
          .child(
            h_flex().flex_1().min_w(0).gap(6).items_center()
              .child(div().font_medium().text_size(13).text_color(t.foreground).truncate().child(title))
              .child(
                h_flex().h(18).px(5).flex_none().items_center().rounded(4)
                  .bg(t.hover).text_color(t.muted).text_size(10.5)
                  .child(div().max_w(110).truncate().child(item.branch))
              )
              .when(Boolean(item.machine), el =>
                el.child(div().flex_none().text_size(10).text_color(t.dim).child(item.machine))
              )
          )
          .child(
            h_flex().gap(4).flex_none().items_center()
              .when(item.modified > 0, el => el.child(pill(`M ${item.modified}`, t.blocked, t.blocked + "22")))
              .when(item.untracked > 0, el => el.child(pill(`+ ${item.untracked}`, t.accent, t.accent + "22")))
              .when(item.ahead > 0, el => el.child(pill(`↑ ${item.ahead}`, t.done, t.done + "24")))
              .when(item.behind > 0, el => el.child(pill(`↓ ${item.behind}`, t.working, t.working + "22")))
          )
          .when(item.dirty, el => el.child(
            h_flex()
              .id(`sweep-diff-${item.spaceId}`)
              .h(22).px(7).flex_none().items_center().rounded(5)
              .bg(t.surface).border(1).border_color(t.border)
              .text_size(11).font_medium().text_color(t.foreground)
              .cursor_pointer().hover(s => s.bg(t.selected))
              .tooltip("Open Changes panel in this space")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.jumpTo(item, true);
              })
              .child("Diff")
          ))
          .when(item.files.length > 0, el => el.child(
            h_flex()
              .id(`sweep-exp-${item.spaceId}`)
              .size(22).flex_none().items_center().justify_center().rounded(5)
              .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.selected).text_color(t.foreground))
              .tooltip(isOpen ? "Hide files" : "Show changed files")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                if (isOpen) this.expanded.delete(item.key);
                else this.expanded.add(item.key);
                cx.notify();
              })
              .child(svg(`mods/workspace-chrome/chevron-${isOpen ? "down" : "right"}.svg`).size(12))
          ))
      )
      .when(isOpen && item.files.length > 0, el => el.child(
        v_flex()
          .px(10).py(6).gap(3)
          .border_t(1).border_color(t.border)
          .bg(t.surface)
          .children(shownFiles.map((f, i) => {
            const color = f.untracked ? t.accent : f.code === "D" ? t.blocked : f.code === "A" ? t.done : t.working;
            return h_flex().id(`sweep-f-${item.spaceId}-${i}`).gap(7).items_center().text_size(11.5)
              .child(div().w(12).flex_none().font_semibold().text_color(color).child(f.code))
              .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(f.path));
          }))
          .when(moreFiles > 0, box => box.child(
            div().pl(19).text_size(11).text_color(t.dim).child(`+${moreFiles} more files`)
          ))
      ));
  }

  cleanRow(item, t) {
    return h_flex()
      .id(`sweep-clean-${item.spaceId}`)
      .h(30).px(10).gap(8).flex_none().items_center().rounded(6)
      .cursor_pointer().hover(s => s.bg(t.hover))
      .on_click(() => this.jumpTo(item, false))
      .child(spaceMark(item.spaceId, item.spaceName, t))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(item.spaceName))
      .child(div().text_size(11).text_color(t.dim).child(item.branch))
      .child(svg("mods/workspace-chrome/check.svg").size(12).text_color(t.done));
  }

  render(cx) {
    const t = theme();
    const attention = this.items.filter(x => x.needsAttention);
    const clean = this.items.filter(x => !x.needsAttention);
    const summary = this.loading
      ? "Scanning spaces…"
      : attention.length > 0
        ? `${attention.length} need attention · ${clean.length} clean`
        : `${clean.length} clean`;

    return v_flex()
      .size_full()
      .bg(t.surface)
      .text_color(t.foreground)
      .child(
        // Header
        h_flex()
          .h(44).px(14).flex_none().items_center().justify_between()
          .border_b(1).border_color(t.border)
          .child(
            h_flex().gap(8).items_center()
              .child(svg("mods/workspace-chrome/git-compare.svg").size(15).text_color(t.foreground))
              .child(div().text_size(13.5).font_semibold().child("Git Sweep"))
              .child(
                h_flex().h(20).px(7).items_center().gap(5).rounded(5)
                  .bg(attention.length > 0 ? t.blocked + "1e" : t.hover)
                  .text_size(11)
                  .text_color(attention.length > 0 ? t.blocked : t.dim)
                  .when(this.loading, el => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.accent).spin(900)))
                  .child(summary)
              )
          )
          .child(
            h_flex().gap(4).items_center()
              .child(
                h_flex().id("sweep-refresh").size(26).items_center().justify_center().rounded(6)
                  .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
                  .tooltip("Refresh all open repos")
                  .on_click((_e, cx) => this.scan(cx))
                  .child(svg("mods/git-sweep/rotate-ccw.svg").size(14))
              )
              .child(
                h_flex().id("sweep-close").size(26).items_center().justify_center().rounded(6)
                  .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
                  .tooltip("Close (Esc)")
                  .on_click(() => this.close())
                  .child(svg("mods/workspace-chrome/x.svg").size(14))
              )
          )
      )
      .child(
        // Body
        v_flex()
          .id("sweep-body")
          .flex_1().min_h(0).p(12).gap(8)
          .overflow_y_scrollbar().mode("hover")
          .when(!this.loading && this.items.length === 0, el => el.child(
            v_flex().py(40).items_center().gap(6).text_color(t.dim)
              .child(div().text_size(13).child("No Git repositories found in open spaces."))
          ))
          .when(!this.loading && this.items.length > 0 && attention.length === 0, el => el.child(
            h_flex().p(14).gap(10).rounded(8).bg(t.done + "18").border(1).border_color(t.done + "40").items_center()
              .child(svg("mods/workspace-chrome/circle-check.svg").size(18).text_color(t.done))
              .child(
                v_flex().gap(2)
                  .child(div().text_size(13).font_semibold().text_color(t.foreground)
                    .child(`All ${clean.length} open repos are clean and pushed`))
                  .child(div().text_size(11.5).text_color(t.muted)
                    .child("Safe to switch projects or wrap up for the day."))
              )
          ))
          .children(attention.map(item => this.repoCard(item, t)))
          .when(clean.length > 0, el => el.child(
            v_flex().mt(attention.length > 0 ? 4 : 0).gap(2)
              .child(
                h_flex().id("sweep-clean-toggle").h(26).px(6).gap(6).items_center().rounded(6)
                  .text_size(11.5).font_medium().text_color(t.dim).cursor_pointer()
                  .hover(s => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => { this.showClean = !this.showClean; cx.notify(); })
                  .child(svg(`mods/workspace-chrome/chevron-${this.showClean ? "down" : "right"}.svg`).size(12))
                  .child(`Clean & pushed (${clean.length})`)
              )
              .when(this.showClean || attention.length === 0, box => box.children(clean.map(item => this.cleanRow(item, t))))
          ))
      )
      .child(
        // Compact legend footer
        h_flex().h(30).px(14).flex_none().items_center().justify_between()
          .border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
          .child("Click a repo to jump · Diff opens Changes panel")
          .child("M modified · + untracked · ↑ unpushed")
      );
  }
}
