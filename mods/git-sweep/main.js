// Seamless right-panel "Repos" mod (bare: true in Herdr 0.1.20 Sheet).
// Unified pixel-aligned layout matching Herdr's native Files / Changes drawers:
// - Running local dev server ports (4-layer filtered, Open in browser / graceful Stop)
// - Uncommitted & unpushed git repositories (expandable changed files + one-click Diff)
// - Collapsible Clean repositories section
// Zero background polling: scans only when revealed or refreshed.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { notify, home, checking, closeOverlay, exec, layout, panes, props, run, setShared, shared, spaces, theme } from "herdr";
import { mergeSpaces, resolveSpace } from './targets.js';
import { parsePorcelain, statusArgs, fileDiff } from './status.js';
import { openPortInBrowser, scanDevPorts, stopVerified, portsReleased } from "./ports.js";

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

import { projectMark, readable } from './marks.js';

function cleanDir(p) {
  return typeof p === "string" ? p.replace(/\/+$/, "") : "";
}

function spaceMark(spaceId, name, t, dim = false) {
  return projectMark(spaceId,name,t).opacity(dim ? 0.86 : 1);
}

function statChip(text, tone, t) {
  return h_flex()
    .h(18).px(5).flex_none().items_center().justify_center().rounded(4)
    .bg(tone + "18").text_size(11).font_medium().text_color(readable(tone,t.selected,t.foreground))
    .child(text);
}

function headerPill(t, text, dotColor = null) {
  return h_flex()
    .h(20).px(6).gap(5).flex_none().items_center().rounded(5)
    .border_1().border_color(t.border)
    .text_size(10.5).font_medium().text_color(t.muted)
    .when(Boolean(dotColor), el => el.child(div().size(5).rounded_full().flex_none().bg(dotColor)))
    .child(text);
}

function liveCwd(space, allPanes) {
  const tabIds = new Set((space.tabs ?? []).map(t => t.id));
  return allPanes.find(p => tabIds.has(p.tab) && p.cwd)?.cwd || space.folder;
}

function sectionHeader(t, label, count, rightEl = null) {
  return h_flex()
    .h(24).px(8).gap(6).flex_none().items_center()
    .text_size(12).font_semibold().text_color(t.foreground)
    .child(label)
    .when(count !== null && count !== undefined, el =>
      el.child(div().text_size(11.5).text_color(readable(t.muted,t.background,t.foreground)).child(String(count)))
    )
    .child(div().flex_1())
    .when(Boolean(rightEl), el => el.child(rightEl));
}

function scanTime(at) {
  if (!at) return '';
  const stamp = new Date(at);
  return [stamp.getHours(),stamp.getMinutes()].map(n => String(n).padStart(2,'0')).join(':');
}

function sectionDivider(t) {
  return div().mx(8).my(7).h(1).flex_none().bg(t.border).opacity(0.6);
}

export default class GitSweep extends View {
  init(_props, cx) {
    this.loading = false;
    this.items = [];
    this.ports = [];
    this.stopping = new Set();
    this.expanded = new Set();
    this.showClean = false;
    this.failures = [];
    this.hovered = null;
    this.wasVisible = false;
    if (!checking() && isPanelVisible()) {
      this.wasVisible = true;
      this.scan(cx);
    }
  }

  buildLocalRoots(sp, ps, repoResults) {
    const seen = new Map();
    const roots = [];
    const add = (spaceId, spaceName, dir, checkout=false) => {
      const norm = cleanDir(dir);
      if (!norm || norm === home()) return;
      const k = `${spaceId}:${norm}`;
      if (seen.has(k)) { if (checkout) seen.get(k).checkout = true; return; }
      const root = {spaceId,spaceName,dir:norm,checkout};
      seen.set(k,root);
      roots.push(root);
    };
    for (const s of sp) {
      if (s.machine) continue;
      add(s.id, s.name, liveCwd(s, ps));
    }
    for (const r of repoResults) {
      if (r.machine || !r.top) continue;
      // A cached scan cannot authorize a closed or repurposed workspace.
      const owner = roots.find(root => r.spaceIds.includes(root.spaceId) &&
        (root.dir === r.top || root.dir.startsWith(r.top + '/')));
      if (owner) add(owner.spaceId, owner.spaceName, r.top, true);
    }
    return roots;
  }

  scan(cx) {
    if (this.loading || checking() || this.stopping.size) return;
    this.confirm = this.optionsFor = this.diff = null;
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
        const failures = [];
        let idx = 0;
        const gitTask = Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, async () => {
          while (idx < targets.length) {
            const i = idx++;
            const { space, cwd, machine } = targets[i];
            try {
              const topRes = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on: machine });
              if (topRes.code !== 0) {
                if (/not a git repository|不是\s*git\s*(仓库|倉庫|版本库|版本庫)/i.test(topRes.stderr)) continue;
                throw Error(topRes.stderr);
              }
              const top = topRes.stdout.replace(/\n$/, "");
              const stRes = await exec("git", statusArgs, { cwd: top, on: machine });
              if (stRes.code !== 0) throw Error(stRes.stderr);
              const parsed = parsePorcelain(stRes.stdout);
              results[i] = {
                key: JSON.stringify([machine, top]),
                top,
                machine,
                spaceId: space.id,
                spaceName: space.name,
                ...parsed,
              };
            } catch (e) { failures.push({name:space.name,error:String(e.message || e)}); }
          }
        }));

        await gitTask;
        this.failures = failures;
        const list = mergeSpaces(results).sort((a, b) => {
          const score = x => (x.dirty ? 4 : 0) + (x.ahead > 0 ? 2 : 0) + (x.behind > 0 ? 1 : 0);
          return score(b) - score(a)
            || (b.files.length - a.files.length)
            || (b.ahead - a.ahead)
            || a.spaceName.localeCompare(b.spaceName);
        });

        this.items = list;
        this.scannedAt = Date.now();
        await this.updatePorts();
        this.publishSummary();
        if (!this.initialExpansion) {
          this.initialExpansion = true;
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
    setShared("repos.summary", {dirty, ports, errors:this.failures.length + Number(!!this.portError), at:this.scannedAt});
  }

  localScan() {
    return scanDevPorts(this.buildLocalRoots(spaces(), panes(), this.items));
  }

  async updatePorts() {
    this.portError = null;
    try { this.ports = await this.localScan(); }
    catch { this.ports = []; this.portError = 'Port scan unavailable · refresh to retry'; }
  }

  stop(rows, cx) {
    if (this.loading || this.stopping.size) return;
    this.confirm = null;
    this.stopping = new Set(rows.map(p => p.key));
    cx.notify();
    cx.spawn(async cx => {
      try {
        await stopVerified(rows, () => this.localScan());
        for (const delay of [100,300,700,1200]) {
          await cx.sleep(delay);
          if (await portsReleased(rows)) {
            notify({title:'Stopped ' + rows.length + ' server(s)',level:'success'});
            return;
          }
        }
        throw Error('A port is still listening. Check the server terminal.');
      } catch (err) { notify({title:'Stop not verified',body:String(err.message || err),level:'error'}); }
      finally {
        await this.updatePorts();
        this.stopping.clear();
        this.publishSummary();
        cx.notify();
      }
    });
  }

  action(t, id, label, click, tip = label) {
    return h_flex().id(id).h(24).px(6).flex_none().items_center().rounded(5)
      .text_size(11.5).text_color(t.foreground).cursor_pointer().tooltip(tip).accessibility_label(tip)
      .hover(s => s.bg(t.selected)).on_click((e,cx) => { cx.stop_propagation(); click(cx); });
  }

  portMenu(item, t) {
    const copy = (url,cx) => {
      cx.write_to_clipboard(url);
      this.optionsFor = null;
      notify({title:'Copied address',body:url});
      cx.notify();
    };
    return h_flex().h(28).pl(22).items_center()
      .child(this.action(t,'copy-local','Copy local',cx => copy(item.url,cx),item.url).child('Copy local'))
      .when(!!item.ponte, el => el.child(this.action(t,'copy-ponte','Copy Ponte',cx => copy(item.ponte,cx),item.ponte + ' · reachability untested').child('Copy Ponte')))
      .when(!item.ponte, el => el.child(div().text_size(11).text_color(t.muted).child('Local only')))
      .child(this.action(t,'close-port-menu','Close',cx => { this.optionsFor = null; cx.notify(); }).child('Close'));
  }

  showDiff(item, file, cx) {
    const view = this.diff = {item, file, lines:['Loading changes…']};
    cx.notify();
    cx.spawn(async cx => {
      try {
        const lines = (await fileDiff(item,file,exec)).split('\n');
        view.lines = lines.slice(0,1500).map(l => l.length > 2000 ? l.slice(0,2000) + '…' : l);
        if (lines.length > 1500) view.lines.push('Showing first 1,500 lines');
      } catch (e) { view.lines = ['Cannot show changes', String(e.message || e)]; }
      if (view === this.diff) cx.notify();
    });
  }

  diffView(t) {
    const {item, file, lines} = this.diff;
    return v_flex().size_full().min_h(0).text_color(t.foreground)
      .child(h_flex().h(32).px(8).items_center().gap(5).flex_none()
        .child(this.action(t,'diff-back','Back to Repos',cx => { this.diff = null; cx.notify(); }).child('‹ Repos'))
        .child(div().flex_1().truncate().text_size(12).child(item.spaceName))
        .child(this.action(t,'diff-all','All changes',() => { this.diff=null; this.jumpTo(item,true); }).child('All changes')))
      .child(div().px(12).py(5).text_size(12).font_medium().truncate().tooltip(file.path).child(file.path))
      .child(v_flex().id('file-diff').flex_1().min_h(0).overflow_y_scrollbar().text_size(12).font_family('JetBrains Mono')
        .children(lines.map(line => div().px(10).py(1).flex_none().when(line.startsWith('+'),e=>e.bg(t.done+'18'))
          .when(line.startsWith('-'),e=>e.bg(t.ansi1+'18')).when(line.startsWith('@@'),e=>e.bg(t.hover)).child(line || ' '))));
  }

  jumpTo(item, openChanges = false) {
    const overlayId = props()?.overlay;
    if (overlayId) closeOverlay(overlayId);
    const ps = panes();
    const valid = spaces().filter(s => {
      const cwd = cleanDir(liveCwd(s, ps));
      return cwd === item.top || cwd.startsWith(item.top+'/');
    });
    const target = resolveSpace(item, valid, ps, shared('sheet.recentPanes'));
    if (!target) { notify({title:"Workspace closed · refresh Repos"}); return; }
    if (!target.active) run("space.select", { id: target.id });
    if (openChanges) {
      const candidates = ps.filter(p => target.tabs.some(tab => tab.id === p.tab) && (p.cwd === item.top || p.cwd?.startsWith(item.top + '/')));
      const pane = candidates.find(p => p.focused) ?? candidates[0];
      if (!pane) { notify({title:'No pane in this checkout · refresh Repos'}); return; }
      if (!pane.focused) run("pane.focus",{pane:pane.pane});
      this.showChanges(target.id);
    }
  }

  showChanges(space) {
    setShared('sheet.changesIntent',{space,at:Date.now()});
    run('layout.select', {stack:'panel-body', child:'changes'});
    run('layout.show', {id:'panel'});
  }

  // All three row types align their 18x18 project icon at the exact same horizontal column:
  // pl(4) + 18px left indicator/chevron slot + gap(6) => icon starts at 28px inside list padding.
  portRow(item, t) {
    const isHovered = this.hovered === `port:${item.key}`;
    const isStopping = this.stopping.has(item.key);

    return h_flex()
      .id(`port-${item.spaceId}-${item.port}`)
      .h(42).pl(4).pr(6).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .tooltip(`${item.url} · ${item.framework} (${item.spaceName}) · ${item.ponte ? "All interfaces" : "Local only"} · click to open · right-click to copy`)
      .on_hover((over, cx) => {
        const k = `port:${item.key}`;
        if (over) this.hovered = k;
        else if (this.hovered === k) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("right", (_e,cx) => { this.optionsFor = this.optionsFor === item.key ? null : item.key; cx.notify(); })
      .on_click(() => openPortInBrowser(item.url))
      .child(
        h_flex().size(18).flex_none().items_center().justify_center()
          .child(
            isStopping
              ? svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.dim).spin(900)
              : div().size(5.5).rounded_full().bg(t.done)
          )
      )
      .child(spaceMark(item.spaceId, item.spaceName, t))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().font_medium().text_size(12.5).child(item.spaceName))
        .child(div().truncate().text_size(11).text_color(t.muted)
          .child((item.ponte ? '*:' : ':')+item.port+' · '+item.framework)))
      .child(this.action(t,'options-'+item.key,'Copy address',cx => {
        this.optionsFor = this.optionsFor === item.key ? null : item.key; cx.notify();
      }).child('•••'))
      .child(h_flex().w(46).flex_none().justify_end()
        .when(isStopping, el => el.child(div().text_size(10).child('Stopping')))
        .when(!isStopping && isHovered && item.canStop, el => el.child(
          this.action(t,'stop-'+item.key,'Stop',cx => this.stop([item],cx),'Stop '+item.framework+' on :'+item.port).text_color(t.ansi1).child('Stop')))
        .when(!item.canStop, el => el.child(div().text_size(11).tooltip('Shared process or port · stop in terminal').child('Shared'))));
  }

  dirtyRow(item, activeSpaceId, t) {
    const isOpen = this.expanded.has(item.key);
    const isHovered = this.hovered === `repo:${item.key}`;
    const isActive = item.spaceIds.includes(activeSpaceId);
    const showBranch = item.branch && item.branch !== "main" && item.branch !== "master";
    const shownFiles = item.files.slice(0, 12);
    const moreFiles = item.files.length - shownFiles.length;
    // Reserve both columns unless upstream arrows need the room.
    const fileTotal = (prefix, count, tone) => count
      ? statChip(prefix+count,tone,t).px(3).min_w(29)
      : div().w(item.ahead || item.behind ? 0 : 29).min_w(0);

    return v_flex()
      .id(`repo-${item.spaceId}`)
      .flex_none()
      .child(
        h_flex()
          .id(`repo-row-${item.spaceId}`)
          .h(30).pl(4).pr(6).gap(6).items_center().rounded(7).cursor_pointer()
          .when(isActive, el => el.bg(t.selected))
          .hover(s => s.bg(t.hover))
          .tooltip(`${item.spaceName} (${item.branch}) · ${item.spaceIds.length} space(s) · click to switch`)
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
                .opacity(isOpen || isHovered ? 0.95 : 0.65)
                .hover(s => s.bg(t.selected).text_color(t.foreground).opacity(1))
                .tooltip(isOpen ? "Hide files" : "Show changed files")
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  if (isOpen) this.expanded.delete(item.key);
                  else this.expanded.add(item.key);
                  cx.notify();
                })
                .child(svg(`mods/workspace-chrome/chevron-${isOpen ? "down" : "right"}.svg`).size(11)))
          )
          .child(spaceMark(item.spaceId, item.spaceName, t))
          .child(
            h_flex().flex_1().min_w(0).gap(5).items_center()
              .child(div().min_w(0).truncate().font_medium().text_size(12.5).text_color(t.foreground).child(item.spaceName))
              .when(showBranch, el => el.child(div().max_w(72).truncate().text_size(11).text_color(t.dim).child(item.branch)))
              .when(Boolean(item.machine), el => el.child(div().flex_none().text_size(10).text_color(t.dim).child(item.machine)))
          )
          .when(item.dirty, el => el.child(h_flex().w(27).flex_none().justify_center()
            .when(isHovered || isOpen, slot => slot.child(this.action(t,'all-'+item.spaceId,'Diff',() => this.jumpTo(item,true),'Open all changes')
              .px(2).text_color(readable(t.accent,t.selected,t.foreground)).child('Diff')))))
          .child(
            h_flex().gap(4).flex_none().items_center()
              .when(!!item.sync && !item.dirty, row => row.child(div().text_size(11).text_color(t.muted).child(item.sync)))
              .when(item.dirty, row => row
                .child(fileTotal('M',item.modified,t.working))
                .child(fileTotal('+',item.untracked,t.done)))
              .when(item.ahead > 0, row => row.child(statChip(`↑${item.ahead}`, t.ansi4, t)))
              .when(item.behind > 0, row => row.child(
                h_flex().h(18).px(5).flex_none().items_center().rounded(4).bg(t.hover)
                  .text_size(10.5).font_medium().text_color(t.muted).child(`↓${item.behind}`)
              ))
          )
      )
      .when(isOpen && item.files.length > 0, el => el.child(
        h_flex().pl(36).pr(4).pt(1).pb(5).items_stretch()
          .child(div().w(1).mr(8).flex_none().bg(t.border).opacity(0.75))
          .child(
            v_flex().flex_1().min_w(0).gap(1)
              .children(shownFiles.map((f, i) => {
                const parts = f.path.split("/");
                const name = parts.pop();
                const dir = parts.length ? `${parts.join("/")}/` : "";
                const tone = f.code === 'U' ? t.ansi1 : f.untracked || f.code === "A" ? t.done : f.code === "D" ? t.muted : t.working;
                const badgeBg = f.code === "D" ? t.hover : `${tone}1a`;
                return h_flex()
                  .id(`repo-f-${item.spaceId}-${i}`)
                  .h(23).px(6).gap(6).items_center().rounded(6).cursor_pointer()
                  .hover(s => s.bg(t.hover))
                  .tooltip(`Show diff · ${f.path}`)
                  .on_click((_e,cx) => this.showDiff(item,f,cx))
                  .child(
                    h_flex().size(15).flex_none().items_center().justify_center().rounded(3.5)
                      .bg(badgeBg).text_size(9.5).font_semibold().text_color(tone).child(f.code)
                  )
                  .child(
                    h_flex().flex_1().min_w(0).text_size(11.5)
                      .when(Boolean(dir), row => row.child(div().min_w(0).truncate().text_color(t.dim).child(dir)))
                      .child(div().flex_none().max_w(170).truncate().text_color(t.muted).child(name))
                  );
              }))
              .when(moreFiles > 0, box => box.child(
                h_flex()
                  .id(`repo-more-${item.spaceId}`)
                  .h(22).pl(27).items_center().rounded(6).cursor_pointer()
                  .text_size(11).text_color(t.dim).hover(s => s.text_color(t.foreground))
                  .on_click(() => this.jumpTo(item, true))
                  .child(`+${moreFiles} more in Changes…`)
              ))
          )
      ));
  }

  cleanRow(item, activeSpaceId, t) {
    const isActive = item.spaceIds.includes(activeSpaceId);
    const isHovered = this.hovered === `clean:${item.key}`;
    const showBranch = item.branch && item.branch !== "main" && item.branch !== "master";
    return h_flex()
      .id(`repo-clean-${item.spaceId}`)
      .h(29).pl(28).pr(8).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
      .when(isActive, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover))
      .tooltip(`${item.spaceName} (${item.branch}) · ${item.spaceIds.length} space(s) · clean`)
      .on_hover((over, cx) => {
        const k = `clean:${item.key}`;
        if (over) this.hovered = k;
        else if (this.hovered === k) this.hovered = null;
        cx.notify();
      })
      .on_click(() => this.jumpTo(item, false))
      .child(spaceMark(item.spaceId, item.spaceName, t, !isActive && !isHovered))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).when(isActive, el => el.font_medium()).text_color(isActive || isHovered ? t.foreground : t.muted).child(item.spaceName))
      .when(showBranch, el => el.child(div().max_w(72).truncate().text_size(11).text_color(t.dim).child(item.branch)))
      .child(
        h_flex().w(16).flex_none().items_center().justify_center()
          .child(svg("mods/workspace-chrome/check.svg").size(11.5).text_color(t.done).opacity(isActive || isHovered ? 0.85 : 0.45))
      );
  }

  render(cx) {
    const visible = isPanelVisible();
    if (visible && !this.wasVisible) {
      this.wasVisible = true;
      this.scan(cx);
    } else if (!visible && this.wasVisible) {
      this.wasVisible = false;
      this.confirm = this.diff = this.optionsFor = null;
    }

    const t = theme();
    if (this.diff) return this.diffView(t);
    const bare = props()?.bare === true;
    const activeSpaceId = spaces().find(s => s.active)?.id ?? null;
    const available = spaces(), ps = panes(), recent = shared('sheet.recentPanes');
    const rows = this.items.map(r => {
      const target = resolveSpace(r, available, ps, recent);
      return target ? {...r, spaceId:target.id, spaceName:target.name} : r;
    });
    const attention = rows.filter(x => x.needsAttention);
    const clean = rows.filter(x => !x.needsAttention);
    const dirty = rows.filter(x => x.dirty);
    const sync = attention.filter(x => !x.dirty);
    const stoppable = this.ports.filter(p => p.canStop);
    const failed = this.failures.length + Number(!!this.portError);
    const repoBadge = this.loading ? 'Scanning…' : failed ? failed+' failed' : null;
    const stamp = this.scannedAt ? new Date(this.scannedAt) : null;
    const updated = scanTime(this.scannedAt);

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
          .when(!!repoBadge, el => el.child(headerPill(t,repoBadge,failed ? t.ansi1 : null)))
          .child(div().flex_1())
          .when(!!stamp, el => el.child(div().text_size(11).text_color(t.muted).truncate().tooltip('Last local Git scan · '+stamp+' · no fetch').child(updated)))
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
                  : svg("mods/git-sweep/refresh.svg").size(12.5)
              )
          )
      )
      .child(
        v_flex()
          .id("repos-list")
          .flex_1().min_h(0).px(6).pb(10).pt(6).gap(1)
          .overflow_y_scrollbar().mode("hover")
          .when(!!this.portError, el => el.child(div().p(8).text_size(12).text_color(t.ansi1).child(this.portError)))
          .when(this.ports.length > 0, el => el
            .child(sectionHeader(t,'Running ports',this.ports.length,
              stoppable.length >= 2 && !this.confirm && !this.loading && !this.stopping.size
                ? this.action(t,'ports-stop-all','Review servers to stop',cx => {this.confirm=stoppable; cx.notify();})
                  .child(stoppable.length === this.ports.length ? 'Stop all…' : 'Stop '+stoppable.length+'…') : null))
            .when(!!this.confirm, el => el.child(v_flex().p(8).rounded(6).bg(t.hover).text_size(12)
              .child('Stop these servers?')
              .children(this.confirm.map(p => div().py(3).truncate().child(p.spaceName+' · :'+p.port+' · '+p.framework)))
              .child(h_flex().justify_end().gap(8)
                .child(this.action(t,'stop-cancel','Cancel',cx => {this.confirm=null; cx.notify();}).child('Cancel'))
                .child(this.action(t,'stop-confirm','Confirm stop',cx => this.stop(this.confirm,cx)).text_color(t.ansi1).child('Stop '+this.confirm.length+' servers')))))
            .when(!this.confirm, el => el.children(this.ports.flatMap(p => this.optionsFor === p.key ? [this.portRow(p,t),this.portMenu(p,t)] : [this.portRow(p,t)])))
            .child(sectionDivider(t)))
          .when(!this.loading && !this.items.length && !this.failures.length, el => el.child(
            div().p(10).text_size(12).text_color(t.muted).child('No Git repositories in open spaces.')))
          .when(this.failures.length > 0, el => el.child(sectionHeader(t,'Scan failed',this.failures.length))
            .children(this.failures.map(f => div().p(6).truncate().tooltip(f.error).text_color(t.ansi1).child(f.name))))
          .when(dirty.length > 0, el => el.child(sectionHeader(t,'Changes',dirty.length))
            .children(dirty.map(item => this.dirtyRow(item,activeSpaceId,t))))
          .when(sync.length > 0, el => el
            .when(dirty.length > 0, box => box.child(sectionDivider(t)))
            .child(sectionHeader(t,'Sync',sync.length))
            .children(sync.map(item => this.dirtyRow(item,activeSpaceId,t))))
          // Clean repos (collapsible, header left-aligned with other sections & icons locked to 28px rail)
          .when(clean.length > 0, el => el
            .when(attention.length > 0, box => box.child(sectionDivider(t)))
            .child(
              h_flex()
                .id("repos-clean-toggle")
                .h(24).px(8).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
                .text_size(12).font_semibold().text_color(t.foreground)
                .hover(s => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => { this.showClean = !this.showClean; cx.notify(); })
                .child("Clean")
                .child(div().text_size(11.5).text_color(readable(t.muted,t.background,t.foreground)).child(String(clean.length)))
                .child(div().flex_1())
                .child(
                  h_flex().w(16).flex_none().items_center().justify_center()
                    .child(svg(`mods/workspace-chrome/chevron-${this.showClean ? "down" : "right"}.svg`).size(12).opacity(0.75))
                )
            )
            .when(this.showClean, box => box.children(clean.map(item => this.cleanRow(item, activeSpaceId, t))))
          )
      );
  }
}
