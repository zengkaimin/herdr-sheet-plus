// Seamless right-panel "Repos" mod (bare: true in Herdr 0.1.20 Sheet).
// Unified pixel-aligned layout matching Herdr's native Files / Changes drawers:
// - Development services grouped by machine. Only local services can be stopped.
// - Uncommitted & unpushed git repositories (expandable changed files + one-click Diff)
// - Collapsible Clean repositories section
// Zero background polling: scans only when revealed or refreshed.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, notify, home, checking, closeOverlay, exec, layout, machines, panes, props, run, setShared, shared, spaces, theme } from "herdr";
import { mergeSpaces, resolveSpace, repoOrder, scanGroups, checkoutRoot, belongsToTask, serviceRoot, verifyServices } from './targets.js';
import { scanCheckout, fileDiff } from './status.js';
import { openPortInBrowser, scanDevPorts, stopVerified, portsReleased, ponteHost, localPonteHost, checkAddress } from "./ports.js";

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

// Focus, pane titles and terminal output never trigger another scan.
function scanKey(slots,all,ps) {
  return JSON.stringify([slots.map(m => [m.name,m.layout]).sort(),all.map(s => [s.id,s.machine,liveCwd(s,ps)]).sort(),
    ps.filter(p => p.cwd).map(p => [p.tab,p.cwd]).sort()]);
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
    this.snapshot = new Map();
    this.items = [];
    this.pendingHosts = new Set();
    this.checks = new Map();
    this.listScroll = ScrollHandle.new();
    this.diffFocus = cx.focus_handle();
    this.diffScroll = ScrollHandle.new();
    this.ports = [];
    this.stopping = new Set();
    this.expanded = new Set();
    this.showClean = false;
    this.failures = [];
    this.hovered = null;
    this.wasVisible = false;
    if (!checking() && isPanelVisible() && !shared('sheet.servicesIntent')?.space) {
      this.wasVisible = true;
      if (shared('sheet.reposHidden')) setShared('sheet.reposHidden',null);
      this.scan(cx);
    }
  }

  buildRoots(machine, sp, ps, repoResults) {
    const seen = new Map();
    const roots = [];
    const add = (spaceId, spaceName, dir, checkout=false, anchor=null) => {
      const norm = cleanDir(dir);
      if (!norm || (!machine && norm === home()) || (machine && /^\/(?:home|Users)\/[^/]+$|^\/root$/.test(norm))) return;
      const k = `${spaceId}:${norm}`;
      if (seen.has(k)) { if (checkout) seen.get(k).checkout = true; return; }
      const root = {spaceId,spaceName,dir:norm,checkout,anchor};
      seen.set(k,root);
      roots.push(root);
    };
    for (const s of sp) {
      if ((s.machine ?? null) !== machine) continue;
      add(s.id, s.name, liveCwd(s, ps));
      // A second terminal in this space may itself be the server's owner.
      for (const p of ps) if (p.cwd && s.tabs.some(t => t.id === p.tab)) add(s.id,s.name,p.cwd);
    }
    for (const r of repoResults) {
      if ((r.machine ?? null) !== machine || !r.top) continue;
      // A cached scan cannot authorize a closed or repurposed workspace.
      const owner = roots.find(root => r.spaceIds.includes(root.spaceId) &&
        (root.dir === r.top || root.dir.startsWith(r.top + '/')));
      if (owner) add(owner.spaceId, owner.spaceName, r.top, true, owner.dir);
    }
    return roots;
  }

  refresh(cx,retry) {
    this.scan(cx,retry);
    cx.notify();
  }

  scan(cx, retry = null) {
    if (this.loading || checking() || this.stopping.size) return;
    this.needsScan = false;
    this.confirm = this.optionsFor = null;
    this.checks.clear();
    const slots = machines();
    const all = spaces(), ps = panes();
    this.slotKey = scanKey(slots,all,ps);
    const groups = new Map(), targets = [];
    const unavailable = slots.filter(m => m.name && m.layout !== 'ready');
    const active = new Set(slots.filter(m => m.layout === 'ready').map(m => m.name));
    for (const space of all) {
      const machine = space.machine ?? null;
      if (machine && !active.has(machine)) continue;
      const cwd = liveCwd(space,ps);
      if (!cwd) continue;
      const target = {spaceId:space.id,spaceName:space.name,cwd,machine};
      targets.push(target);
      if (retry && (machine !== retry.machine || (retry.spaceId && space.id !== retry.spaceId))) continue;
      if (!groups.has(machine)) groups.set(machine,[]);
      if (!retry?.port) groups.get(machine).push(target);
    }
    this.unavailable = unavailable;
    const prior = this.snapshot;
    this.snapshot = new Map();
    for (const target of targets) {
      const old = prior.get(target.spaceId);
      if (old && old.cwd === target.cwd && old.machine === target.machine)
        this.snapshot.set(target.spaceId,{...old,spaceName:target.spaceName});
    }
    this.pendingHosts = new Set(groups.keys());
    this.total = [...groups.values()].reduce((n,items) => n + items.length,0);
    this.completed = 0;
    this.failures = retry ? this.failures.filter(f => f !== retry) : [];
    this.ports = this.ports.filter(p => targets.some(t => t.spaceId === p.spaceId && t.machine === p.machine));
    const job = this.job = {};
    this.loading = true;
    const current = () => job === this.job;
    // scan() also runs while rendering. Only handlers and tasks may notify GPUI.
    const update = () => { this.items = mergeSpaces([...this.snapshot.values()]).sort(repoOrder); };
    update();
    cx.spawn(async cx => {
      try {
        await scanGroups(groups,async target => {
          try {
            const result = await scanCheckout(target,exec,current);
            if (!current()) return;
            if (result) this.snapshot.set(target.spaceId,result);
            else this.snapshot.delete(target.spaceId);
          } catch (err) {
            if (!current()) return;
            this.snapshot.delete(target.spaceId);
            this.failures.push({...target,error:String(err.message || err)});
          }
          this.completed++;
          update();
          cx.notify();
        },async machine => {
          if (!retry || retry.port) await this.updatePorts(machine, current);
          if (current()) { this.pendingHosts.delete(machine); cx.notify(); }
        },current);
      } finally {
        if (current()) {
          this.loading = false;
          if (!retry) this.scannedAt = Date.now();
          this.publishSummary();
          if (!this.initialExpansion) {
            this.initialExpansion = true;
            const dirty = this.items.filter(x => x.dirty);
            if (dirty.length === 1) this.expanded.add(dirty[0].key);
          }
          cx.notify();
        }
      }
    });
  }

  publishSummary() {
    if (checking()) return;
    const dirty = this.items.filter(x => x.needsAttention).length;
    setShared('repos.summary',{dirty,ports:this.ports.length,errors:this.failures.length + (this.unavailable?.length ?? 0),at:this.scannedAt});
  }

  async serviceRoots(machine) {
    // An agent in a second pane can own a worktree absent from the Repos list.
    // Resolve it on demand, also during the final local stop check.
    const scope = this.scope;
    const folder = scope?.machine === machine && this.taskFolder(scope,spaces(),panes());
    const top = folder && await serviceRoot(machine,folder,exec);
    const all = spaces(), ps = panes();
    const extra = top && scope === this.scope && this.taskFolder(scope,all,ps);
    const repos = extra ? [...this.items,{machine,top,spaceIds:[scope.space]}] : this.items;
    return this.buildRoots(machine,all,ps,repos);
  }

  async localScan() {
    if (this.localHost === undefined) this.localHost = await localPonteHost();
    return scanDevPorts(await this.serviceRoots(null),exec,null,this.localHost);
  }

  async updatePorts(machine = null, current = () => true) {
    let rows = [], error;
    try {
      if (!machine) rows = await this.localScan();
      else {
        const roots = await this.serviceRoots(machine);
        const host = await ponteHost(machine);
        if (!current()) return;
        rows = await scanDevPorts(roots,exec,machine,host);
      }
      rows = await verifyServices(rows,this.scope,exec,current);
    } catch (err) { error = String(err.message || err); }
    if (!current()) return;
    this.ports = this.ports.filter(p => p.machine !== machine).concat(rows)
      .sort((a,b) => (a.machine || '').localeCompare(b.machine || '') || a.port-b.port);
    this.failures = this.failures.filter(f => !f.port || f.machine !== machine);
    if (error) this.failures.push({machine,port:true,spaceName:'Services',error});
  }

  taskFolder(scope,all,ps) {
    if (!scope) return null;
    const s = all.find(s => s.id === scope.space && (s.machine ?? null) === scope.machine);
    const p = ps.find(p => p.pane === scope.pane && p.terminal === scope.address && s?.tabs.some(t => t.id === p.tab));
    return p && (p.cwd || s.folder) === scope.folder ? scope.folder : null;
  }

  stop(rows, cx) {
    if (this.loading || this.stopping.size) return;
    const scope = this.scope;
    this.confirm = null;
    this.stopping = new Set(rows.map(p => p.key));
    cx.notify();
    cx.spawn(async cx => {
      try {
        await stopVerified(rows,async () => {
          // Resolve working trees before the final PID/start-time check.
          const allowed = await verifyServices(rows,scope,exec);
          const live = await this.localScan();
          if (scope !== this.scope || (scope && !this.taskFolder(scope,spaces(),panes())))
            throw Error('Task changed. Reopen its services.');
          return live.filter(p => allowed.some(a => a.key === p.key && a.cwd === p.cwd &&
            a.projectRoot === p.projectRoot && a.ownerDir === p.ownerDir &&
            (!scope || belongsToTask(scope,scope.folder,a))));
        });
        for (const delay of [100,300,700,1200]) {
          await cx.sleep(delay);
          if (await portsReleased(rows)) {
            notify({title:rows.length === 1 ? 'Stopped '+rows[0].spaceName+' · :'+rows[0].port : 'Stopped '+rows.length+' local servers',level:'success'});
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

  checkPort(item,url,cx) {
    const key = item.key + url;
    if (this.checks.get(key)?.busy) return;
    const check = {busy:true,label:'Checking…'};
    this.checks.set(key,check);
    cx.notify();
    cx.spawn(async cx => {
      check.label = await checkAddress(url);
      check.busy = false;
      if (this.checks.get(key) === check) cx.notify();
    });
  }

  locate(item) {
    const space = spaces().find(s => s.id === item.spaceId && (s.machine ?? null) === item.machine);
    const pane = space && panes().find(p => space.tabs.some(t => t.id === p.tab) && p.cwd === item.cwd);
    if (pane) run('pane.focus',{pane:pane.pane});
    else if (space) run('space.select',{id:space.id});
    else notify({title:'Workspace closed · refresh Repos'});
  }

  portMenu(item, t) {
    const copy = (url,cx) => {
      cx.write_to_clipboard(url);
      this.optionsFor = null;
      notify({title:'Copied address',body:url});
      cx.notify();
    };
    const url = item.machine ? item.ponte : item.url;
    const check = url && this.checks.get(item.key + url);
    const hint = item.machine && !url ? (item.wildcard ? 'No Ponte address configured' : 'Loopback on '+item.machine) : url;
    return v_flex().pl(28).pr(6).pb(4).flex_none()
      .child(h_flex().h(22).items_center().gap(4)
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).tooltip(hint).child(hint))
        .when(!!url, el => el.child(this.action(t,'port-check','Check address',cx => this.checkPort(item,url,cx),
          'HTTP HEAD from this computer · '+url).child(check?.label ?? 'Check'))))
      .child(h_flex().h(26).items_center()
        .child(this.action(t,'copy-local','Copy loopback',cx => copy(item.url,cx),item.url+' on '+(item.machine || 'this computer'))
          .child(item.machine ? 'Copy loopback' : 'Copy local'))
        .when(!!item.ponte, el => el.child(this.action(t,'copy-ponte','Copy Ponte',cx => copy(item.ponte,cx),item.ponte).child('Copy Ponte')))
        .child(this.action(t,'locate-port','Locate project',() => this.locate(item)).child('Locate')));
  }

  activity(item) {
    return JSON.stringify(agents().filter(a => item.spaceIds.includes(a.space)).map(a => [a.pane,a.seq]));
  }

  canReview(item) {
    if (item.machine && !machines().some(m => m.name === item.machine && m.layout === 'ready')) return false;
    const ps = panes();
    return spaces().some(s => {
      if ((s.machine ?? null) !== item.machine || !item.spaceIds.includes(s.id)) return false;
      const cwd = cleanDir(liveCwd(s,ps));
      return checkoutRoot(this.items,item.machine,cwd) === item.top;
    });
  }

  showDiff(item, file, cx, refresh = false) {
    if (!file) return;
    if (!this.canReview(item)) { notify({title:'Checkout unavailable · refresh Repos'}); return; }
    const view = this.diff = {item,file,activity:this.activity(item),lines:['Loading changes…']};
    this.diffFocus.focus();
    this.diffScroll.scroll_to_item(0);
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (refresh) {
          const fresh = await scanCheckout({...item,cwd:item.top},exec);
          if (view !== this.diff) return;
          if (fresh?.key !== item.key || !this.canReview(item)) throw Error('Checkout changed. Refresh Repos.');
          const updated = fresh.files.find(f => f.path === file.path);
          if (!updated) throw Error('This file has no remaining changes. Refresh Repos.');
          view.item = {...item,...fresh};
          view.file = updated;
        }
        const diff = await fileDiff(view.item,view.file,exec);
        if (view !== this.diff) return;
        const lines = diff.split('\n');
        view.lines = lines.slice(0,1500).map(l => l.length > 2000 ? l.slice(0,2000) + '…' : l);
        if (lines.length > 1500) view.lines.push('Showing first 1,500 lines');
        if (diff.length <= 1000000 && !diff.startsWith('No remaining changes')) view.copy = diff;
      } catch (e) { view.lines = ['Cannot show changes',String(e.message || e)]; }
      if (view === this.diff) cx.notify();
    });
  }

  diffView(t) {
    const {item,file,lines,activity,copy} = this.diff;
    const index = item.files.findIndex(f => f.path === file.path);
    const path = file.path.split('/');
    const basename = path.pop();
    const context = [item.machine || 'This computer',item.spaceName,item.branch].filter(Boolean).join(' · ');
    const available = this.canReview(item);
    const changed = activity !== this.activity(item);
    const back = cx => { this.diff = null; cx.notify(); };
    const copyText = (text,title,cx) => { cx.write_to_clipboard(text); notify({title}); };
    const go = (step,cx) => this.showDiff(item,item.files[index+step],cx);
    const arrow = (step,dir,tip) => {
      const icon = svg('mods/workspace-chrome/chevron-'+dir+'.svg').size(13);
      return available && item.files[index+step] ? this.action(t,'diff-'+dir,tip,cx => go(step,cx)).child(icon)
        : h_flex().w(25).justify_center().text_color(t.dim).opacity(0.45).child(icon);
    };
    return v_flex().id('repo-diff').size_full().min_h(0).text_color(t.foreground)
      .track_focus(this.diffFocus)
      .on_key_down((e,cx) => {
        const m = e.modifiers || {};
        if (m.control || m.platform || m.alt || m.shift) return;
        if (e.key === 'escape') back(cx);
        else if (e.key === 'j' || e.key === 'right') go(1,cx);
        else if (e.key === 'k' || e.key === 'left') go(-1,cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().h(32).px(8).items_center().gap(5).flex_none()
        .child(this.action(t,'diff-back','Back to Repos · Esc',back).child('‹ Repos'))
        .child(div().flex_1().min_w(0).truncate().text_size(12).tooltip(context).child(item.machine || item.spaceName))
        .when(available,el => el.child(this.action(t,'diff-all','All changes',() => { this.diff=null; this.jumpTo(item,true); }).child('All changes'))))
      .child(div().px(12).text_size(11).text_color(t.muted).truncate().tooltip(context)
        .child([item.machine && item.spaceName,item.branch].filter(Boolean).join(' · ')))
      .child(h_flex().h(27).px(12).gap(6).flex_none().items_center()
        .child(h_flex().flex_1().min_w(0).text_size(12).tooltip(file.path)
          .when(path.length > 0, el => el.child(div().min_w(0).truncate().text_color(t.muted).child(path.join('/')+'/')))
          .child(div().max_w(164).truncate().font_medium().child(basename)))
        .child(this.action(t,'copy-file','Copy path',cx => copyText(file.path,'Copied path',cx),file.path).child('Copy path')))
      .child(h_flex().h(30).px(6).items_center().flex_none().border_b(1).border_color(t.border)
        .child(arrow(-1,'left','Previous file · K'))
        .child(div().text_size(11).text_color(t.muted).child((index+1)+' / '+item.files.length))
        .child(arrow(1,'right','Next file · J'))
        .child(div().flex_1())
        .when(!!copy,el => el.child(this.action(t,'copy-diff','Copy full diff',cx => copyText(copy,'Copied diff',cx)).child('Copy diff')))
        .when(available,el => el.child(this.action(t,'reload-diff','Reload file changes',cx => this.showDiff(item,file,cx,true))
          .child(svg('mods/git-sweep/refresh.svg').size(13)))))
      .when(!available || changed,el => el.child(div().px(12).py(4).text_size(11).text_color(t.muted)
        .child(available ? 'Agent activity changed · reload to check' : 'Checkout unavailable · last preview')))
      .child(v_flex().id('file-diff').flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.diffScroll)
        .on_click(() => this.diffFocus.focus()).text_size(12).font_family('JetBrains Mono')
        .children(lines.map(line => div().px(10).py(1).flex_none().when(line.startsWith('+'),e=>e.bg(t.done+'18'))
          .when(line.startsWith('-'),e=>e.bg(t.ansi1+'18')).when(line.startsWith('@@'),e=>e.bg(t.hover)).child(line || ' '))));
  }

  jumpTo(item, openChanges = false) {
    if (!this.canReview(item)) { notify({title:'Checkout unavailable · refresh Repos'}); return; }
    const overlayId = props()?.overlay;
    if (overlayId) closeOverlay(overlayId);
    const ps = panes();
    const valid = spaces().filter(s => {
      const cwd = cleanDir(liveCwd(s, ps));
      return checkoutRoot(this.items,item.machine,cwd) === item.top;
    });
    const target = resolveSpace(item, valid, ps, shared('sheet.recentPanes'));
    if (!target) { notify({title:"Workspace closed · refresh Repos"}); return; }
    if (!target.active) run("space.select", { id: target.id });
    if (openChanges) {
      const candidates = ps.filter(p => target.tabs.some(tab => tab.id === p.tab) && checkoutRoot(this.items,item.machine,p.cwd) === item.top);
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
    const url = item.machine ? item.ponte : item.url;
    const address = url || item.url+' on '+item.machine;
    const toggle = cx => { this.optionsFor = this.optionsFor === item.key ? null : item.key; cx.notify(); };
    const scope = item.machine ? (item.ponte ? 'Ponte' : item.wildcard ? 'Remote' : 'Loopback') : '';

    return h_flex()
      .id(`port-${item.spaceId}-${item.port}`)
      .h(42).pl(4).pr(6).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .tooltip([item.machine || 'This computer',item.spaceName,address,item.wildcard ? 'All interfaces' : 'Loopback only',
        url ? 'Click to open' : 'Click for details','Right-click for addresses'].join(' · '))
      .on_hover((over, cx) => {
        const k = `port:${item.key}`;
        if (over) this.hovered = k;
        else if (this.hovered === k) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("right", (_e,cx) => toggle(cx))
      .on_click((_e,cx) => url ? openPortInBrowser(url) : toggle(cx))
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
          .child((item.wildcard ? '*:' : ':')+item.port+' · '+item.framework)))
      .child(this.action(t,'options-'+item.key,'Service actions',toggle).child('•••'))
      .child(h_flex().w(item.machine ? 62 : 46).flex_none().justify_end()
        .when(!!item.machine, el => el.child(div().text_size(11).text_color(t.muted).child(scope)))
        .when(isStopping, el => el.child(div().text_size(10).child('Stopping')))
        .when(!this.loading && !isStopping && isHovered && item.canStop, el => el.child(
          this.action(t,'stop-'+item.key,'Stop',cx => this.stop([item],cx),'Stop '+item.framework+' on :'+item.port).text_color(t.ansi1).child('Stop')))
        .when(!item.machine && !item.canStop, el => el.child(div().text_size(11).tooltip('Shared process or port · stop in terminal').child('Shared'))));
  }

  portRows(ports,t) {
    const result = [];
    const multiple = !this.scope && (ports.some(p => p.machine) || spaces().some(s => s.machine));
    let previous;
    for (const item of ports) {
      if (multiple && previous !== item.machine) result.push(div().pl(8).pt(4).pb(2).text_size(11)
        .text_color(readable(t.muted,t.background,t.foreground)).truncate().child(item.machine || 'This computer'));
      previous = item.machine;
      result.push(this.portRow(item,t));
      if (this.optionsFor === item.key) result.push(this.portMenu(item,t));
    }
    return result;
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
          .tooltip(`${item.machine || "This computer"} · ${item.spaceName} (${item.branch}) · ${item.spaceIds.length} space(s) · click to switch`)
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
              .when(Boolean(item.machine), el => el.child(div().flex_none().max_w(70).truncate().text_size(11).text_color(t.muted).child(item.machine)))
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
      .tooltip(`${item.machine || "This computer"} · ${item.spaceName} (${item.branch}) · ${item.spaceIds.length} space(s) · clean`)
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
      .when(Boolean(item.machine), el => el.child(div().max_w(80).truncate().text_size(11).text_color(t.muted).child(item.machine)))
      .child(
        h_flex().w(16).flex_none().items_center().justify_center()
          .child(svg("mods/workspace-chrome/check.svg").size(11.5).text_color(t.done).opacity(isActive || isHovered ? 0.85 : 0.45))
      );
  }

  render(cx) {
    const visible = isPanelVisible();
    const request = shared('sheet.servicesIntent');
    const slots = machines();
    const t = theme();
    const opening = visible && !this.wasVisible;
    this.wasVisible = visible;
    if (!visible) {
      this.confirm = this.diff = this.optionsFor = this.scope = null;
      if (this.loading) { this.job = null; this.loading = false; }
      return div();
    }
    const reopened = shared('sheet.reposHidden') === true;
    if (reopened) {
      setShared('sheet.reposHidden',null);
      this.confirm = this.diff = this.optionsFor = this.scope = null;
      this.job = null;
      this.loading = false;
    }
    const requested = request?.space && Date.now()-request.at < 5000;
    if (request?.space) setShared('sheet.servicesIntent',null);
    if (requested) {
      this.diff = this.confirm = this.optionsFor = null;
      this.scope = request.reset ? null : request;
    }
    const available = spaces(), ps = panes(), recent = shared('sheet.recentPanes');
    const changed = this.slotKey && this.slotKey !== scanKey(slots,available,ps);
    if (changed || (requested && this.loading)) {
      this.needsScan = true;
      this.job = null;
      this.loading = false;
      this.confirm = this.optionsFor = null;
    }
    if (!this.diff && (opening || reopened || requested || this.needsScan)) this.scan(cx);
    if (this.diff) return this.diffView(t);

    const bare = props()?.bare === true;
    const activeSpaceId = available.find(s => s.active)?.id ?? null;
    const scope = this.scope;
    const project = scope && available.find(s => s.id === scope.space && (s.machine ?? null) === scope.machine);
    const folder = this.taskFolder(scope,available,ps);
    const leaf = folder && cleanDir(folder) !== cleanDir(project?.folder) && cleanDir(folder).split('/').pop();
    const label = project?.name || 'Services';
    const scopeName = scope && [scope.machine,leaf && leaf !== label ? label+' / '+leaf : label].filter(Boolean).join(' · ');
    if (scope && !folder) this.confirm = this.optionsFor = null;
    const inScope = machine => !scope || machine === scope.machine;
    const online = machine => !machine || slots.some(m => m.name === machine && m.layout === 'ready');
    const ports = this.ports.filter(p => {
      if (!online(p.machine) || !inScope(p.machine) || this.pendingHosts?.has(p.machine)) return false;
      if (!scope) return true;
      return belongsToTask(scope,folder,p);
    });
    const rows = scope ? [] : this.items.filter(r => online(r.machine)).map(r => {
      const target = resolveSpace(r,available,ps,recent);
      return target ? {...r, spaceId:target.id, spaceName:target.name} : null;
    }).filter(Boolean);
    const attention = rows.filter(x => x.needsAttention);
    const clean = rows.filter(x => !x.needsAttention);
    const dirty = rows.filter(x => x.dirty);
    const sync = attention.filter(x => !x.dirty);
    const stoppable = ports.filter(p => p.canStop && !p.machine);
    const offline = slots.filter(m => m.name && inScope(m.name) && m.layout !== 'ready');
    const failed = this.failures.filter(f => inScope(f.machine) && online(f.machine) && (!scope || f.port || f.spaceId === scope.space));
    const pending = [...(this.pendingHosts ?? [])].filter(inScope);
    const repoBadge = this.loading ? (this.completed < this.total ? this.completed+'/'+this.total : 'Services…') : failed.length ? failed.length+' failed' : null;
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
          .when(!scope,e => e.child((bare ? div().font_medium() : div().font_semibold()).child("Repos")))
          .when(!!scope,e => e.child(this.action(t,'services-back','Back to Repos',cx => {
            this.scope=this.confirm=this.optionsFor=null;cx.notify();
          }).child('‹ Repos')).child(div().min_w(0).truncate().tooltip([scopeName,folder].filter(Boolean).join(' · ')).child(scopeName)))
          .when(!!repoBadge, el => el.child(headerPill(t,repoBadge,failed.length ? t.ansi1 : null)))
          .child(div().flex_1())
          .when(!scope && !!stamp, el => el.child(div().text_size(11).text_color(t.muted).truncate().tooltip('Last full Git scan · '+stamp+' · no fetch').child(updated)))
          .child(
            h_flex()
              .id("repos-refresh")
              .size(22).flex_none().items_center().justify_center().rounded(5)
              .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Refresh repos & ports")
              .on_click((_e, cx) => this.refresh(cx))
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
          .when(!scope, el => el.track_scroll(this.listScroll))
          .when(offline.length > 0, el => el.children(offline.map(m => h_flex().px(8).gap(5).h(28).items_center()
            .child(div().flex_1().truncate().text_color(t.muted).text_size(12).child(m.name+' · '+(m.layout === 'loading' ? 'Loading…' : 'Offline')))
            .child(this.action(t,'manage-'+m.name,'Manage machines',()=>run('app.settings',{section:'machines'})).child('Manage')))))
          .when(this.loading && pending.length > 0, el => el.child(div().px(8).py(4).truncate().text_size(11).text_color(t.muted)
            .child('Updating '+pending.map(name => name || 'this computer').join(', ')+'…')))
          .when(ports.length > 0, el => el
            .child(sectionHeader(t,'Running ports',ports.length,
              stoppable.length >= 2 && !this.confirm && !this.loading && !this.stopping.size
                ? this.action(t,'ports-stop-all','Review local servers to stop',cx => {this.confirm=stoppable; cx.notify();})
                  .child('Stop '+stoppable.length+' local…') : null))
            .when(!!this.confirm, el => el.child(v_flex().p(8).rounded(6).bg(t.hover).text_size(12)
              .child('Stop these local servers?')
              .children(this.confirm.map(p => div().py(3).truncate().child(p.spaceName+' · :'+p.port+' · '+p.framework)))
              .child(h_flex().justify_end().gap(8)
                .child(this.action(t,'stop-cancel','Cancel',cx => {this.confirm=null; cx.notify();}).child('Cancel'))
                .child(this.action(t,'stop-confirm','Confirm stop',cx => this.stop(this.confirm,cx)).text_color(t.ansi1).child('Stop '+this.confirm.length+' servers')))))
            .when(!this.confirm, el => el.children(this.portRows(ports,t)))
            .when(!scope, el => el.child(sectionDivider(t))))
          .when(!this.loading && !offline.length && !failed.length && (scope ? !ports.length : !rows.length), el => el.child(
            div().p(10).text_size(12).text_color(t.muted).child(!scope ? 'No Git repositories in open spaces.' :
              !folder ? 'Task folder unavailable.' : 'No recognized services for this project.')))
          .when(failed.length > 0, el => el.child(sectionHeader(t,'Scan failed',failed.length))
            .children(failed.map((f,i) => h_flex().px(8).h(28).gap(5).items_center().tooltip(f.error)
              .child(div().flex_1().truncate().text_size(12).text_color(readable(t.ansi1,t.background,t.foreground))
                .child([f.machine,f.spaceName].filter(Boolean).join(' · ')))
              .when(!this.loading,e => e.child(this.action(t,'retry-'+i,'Retry scan',cx => this.refresh(cx,f),f.error).child('Retry'))))))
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
