import { div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { closeOverlay, exec, keys, knownAgents, machines, notify, openOverlay, panes, props, run, setShared, shared, spaces, window } from "herdr";
import { markFill } from './marks.js';
import { coreMachines, DEFAULT_COLOR, PALETTE, place, toggleSpacePin } from "./spaces.js";
import { machineState, machineTarget, stateName } from './machines.js';

export function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

export function icon(name, size) {
  const path = name.includes("/") ? name : `mods/workspace-chrome/${name}.svg`;
  return svg(path).size(size).flex_none();
}

export class SidebarMenu {
  constructor(options, cx) {
    this.options = options;
    this.at = 0;
    this.colors = false;
    this.focus = cx.focus_handle();
    this.focus.focus();
    if (options.menu === 'agent') {
      this.scroll = ScrollHandle.new();
      return;
    }
    if (options.menu !== "space") {
      this.scroll = ScrollHandle.new();
      cx.spawn(async cx => {
        try { this.coreMachines = await coreMachines(); cx.notify(); } catch {}
      });
      return;
    }
    const space = spaces().find(s => s.id === options.space);
    const cwd = space && place(space, panes());
    if (!cwd) return;
    cx.spawn(async cx => {
      try {
        const on = space.machine;
        const [top, common] = await Promise.all([
          exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
          exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
        ]);
        if (top.code === 0 && common.code === 0) {
          this.git = common.stdout.replace(/\n$/, "") === `${top.stdout.replace(/\n$/, "")}/.git` ? "main" : "linked";
          cx.notify();
        }
      } catch {}
    });
  }

  agentItems() {
    const {space:id,pane,address,machine} = this.options;
    const close = () => closeOverlay(props().overlay);
    const back = () => { this.launcher = null; this.at = 0; this.selectedKey = null; };
    // Menus can outlive a terminal, a transport or even the tab containing it.
    const use = action => cx => {
      const space = spaces().find(s => s.id === id && (s.machine ?? null) === machine);
      const target = panes().find(p => p.pane === pane && p.terminal === address && space?.tabs.some(t => t.id === p.tab));
      if (!target || machineState(machine,machines()) !== 'ready') {
        close();
        notify({title:'Task no longer available',body:'Check the machine and reopen the task menu.'});
        return;
      }
      action(target.cwd || space.folder,cx);
    };
    if (this.launcher) {
      const {choices,message} = this.launcher;
      return [
        {label:'Back',icon:'chevron-left',action:back},
        ...(choices.length ? choices.map(a => ({
          key:'agent:'+a.key+':'+a.name,label:a.name,icon:'terminal',action:use(folder => {
            if (!folder || this.launcher.folder !== folder) { close(); notify({title:'Folder changed · reopen the task menu'}); return; }
            close();
            run('tab.new',{space:id,folder,argv:a.run});
          }),
        })) : [{label:message,icon:'terminal',action:back}]),
      ];
    }
    const copy = remote => use((cwd,cx) => {
      if (cwd) cx.write_to_clipboard(remote ? machine+':'+cwd : cwd);
      close();
      notify({title:cwd ? 'Copied project path' : 'No project folder'});
    });
    return [
      {label:'Show changes', icon:'git-compare', action:use(() => {
        close();
        setShared('sheet.changesIntent',{space:id,at:Date.now()});
        run('pane.focus',{pane});
        run('layout.select',{stack:'panel-body',child:'changes'});
        run('layout.show',{id:'panel'});
      })},
      {label:'Running services', icon:'server', action:use(folder => {
        close();
        setShared('sheet.servicesIntent',{space:id,pane,address,folder,machine,at:Date.now()});
        run('layout.select',{stack:'panel-body',child:'git-sweep'});
        run('layout.show',{id:'panel'});
      })},
      {label:'New agent here…',icon:'plus',action:use((folder,cx) => {
        if (!folder) { notify({title:'No project folder'}); return; }
        this.at = 0;
        this.selectedKey = null;
        const menu = this.launcher = {folder,choices:[],message:'Checking installed agents…'};
        cx.spawn(async cx => {
          try {
            menu.choices = (await knownAgents({on:machine})).filter(a => a.installed);
            menu.message = 'No installed agents';
          } catch { menu.message = 'Cannot load agents'; }
          cx.notify();
        });
      })},
      {label:'Copy folder path',icon:'folder',action:copy(false)},
      ...(machine ? [{label:'Copy machine:path',icon:'monitor',action:copy(true)}] : []),
      {label:'Previous pane',icon:'chevron-left',action:() => { close(); run('sheet-tabs-plus.previousPane'); }},
      {label:'Pane actions…',icon:'terminal',separated:true,action:use(() => {
        close();
        openOverlay({mod:'menu',kind:'popup',width:210,props:{tab:'pane',target:{pane,terminal:address}}});
      })},
    ];
  }

  machines() {
    const close = () => closeOverlay(props().overlay);
    const all = spaces(), slots = machines(), ps = panes(), history = shared('sheet.recentPanes'), last = shared('sheet.lastPanes');
    const active = all.find(s => s.active)?.machine ?? null;
    const names = new Set([...slots,...(this.coreMachines ?? [])].map(m => m.name).filter(Boolean));
    for (const s of all) if (s.machine) names.add(s.machine);
    return [
      ...[null,...[...names].sort()].map(name => {
        const info = this.coreMachines?.find(m => m.name === name);
        const state = machineState(name,slots,info);
        const target = machineTarget(name,all,ps,history,last);
        return {
          key:JSON.stringify(['machine',name,target.space?.id]),label:name ?? "This computer", icon:name ? "server" : "monitor", checked:name === active,
          hint:state !== 'ready' ? stateName[state] : target.space?.name || 'New space',
          tip:state !== 'ready' ? stateName[state] + ' · Manage machines' : [name,target.space?.name,target.space?.branch].filter(Boolean).join(' · '),
          action:() => {
            close();
            if (state !== 'ready' || machineState(name,machines(),info) !== 'ready')
              return run('app.settings',{section:'machines'});
            const {space,pane} = machineTarget(name,spaces(),panes(),shared('sheet.recentPanes'),shared('sheet.lastPanes'));
            if (space?.id !== target.space?.id || pane !== target.pane) return;
            if (!space) {
              if (!target.space) run('space.new',{machine:name ?? ''});
              return;
            }
            if (space.active) return;
            setShared('sheet.resumeSpace',{space:space.id,at:Date.now()});
            if (pane) run('pane.focus',{pane});
            else run('space.select',{id:space.id});
          },
        };
      }),
      { label: "Add machine", icon: "plus", action: () => { close(); run("mod.open", { name: "machine-add" }); } },
      { label: "Manage machines", icon: "settings", action: () => { close(); run("app.settings", { section: "machines" }); } },
    ];
  }

  spaceItems() {
    const { space: id } = this.options;
    const command = (label, icon, name) => ({ label, icon, hint: formatShortcut(keys().find(b => b.section === "global"
      && (b.action === name || b.action === `${name}:${id}`))?.keys, window()?.platform === "macos"), action: () => {
      closeOverlay(props().overlay);
      run(name, { id });
    } });
    const worktree = (label, action) => ({ label, icon: "git-branch", action: () => {
      closeOverlay(props().overlay);
      openOverlay({ mod: "worktree", kind: "dialog",
        ...(action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }),
        props: { space: id, action } });
    } });
    const iconAction = (label, glyph, action) => ({
      label,
      icon: glyph,
      action: () => {
        closeOverlay(props().overlay);
        setShared("spaces.iconAction", { spaceId: id, action, at: Date.now() });
        run("sheet-side-plus.iconAction");
      },
    });
    const pinned = Boolean(this.options.pinned);
    return [
      command("Rename", "square-pen", "space.rename"),
      {
        label: pinned ? "Unpin" : "Pin to top",
        icon: pinned ? "pin-off" : "pin",
        action: () => {
          closeOverlay(props().overlay);
          toggleSpacePin(id);
        },
      },
      iconAction("Set icon…", "mods/sheet-side-plus/image.svg", "pick"),
      ...(this.options.hasOverride
        ? [iconAction("Reset icon", "mods/sheet-side-plus/rotate-ccw.svg", "reset")]
        : this.options.hasAutoIcon
          ? [iconAction("Hide icon", "mods/sheet-side-plus/eye-off.svg", "hide")]
          : []),
      ...(this.git ? [worktree("New worktree", "new"), worktree("Open worktree", "open")] : []),
      ...(this.git === "linked" ? [worktree("Remove worktree", "remove")] : []),
      { label: "Color", icon: "circle-check", action: () => { this.colors = !this.colors; this.colorAt = -1; } },
      { ...command("Close", "x", "space.close"), separated: true },
    ];
  }

  chooseColor(token) {
    const id = this.options.space;
    const ids = shared('sheet.projectIds') ?? {};
    const colors = {...shared('space.colors')};
    for (const s of spaces()) if ((ids[s.id] ?? s.id) === (ids[id] ?? id)) colors[s.id] = token;
    setShared('space.colors', colors);
    closeOverlay(props().overlay);
  }

  render(t) {
    const task = this.options.menu === 'agent';
    const menu = task ? this.agentItems() : this.options.menu === "space" ? this.spaceItems() : this.machines();
    const rowKey = item => item.key || item.label;
    if (this.selectedKey) this.at = menu.findIndex(item => rowKey(item) === this.selectedKey);
    const selected = shared("space.colors")?.[this.options.space] ?? DEFAULT_COLOR;
    return v_flex().id("sheet-side-menu").track_focus(this.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(Boolean(this.scroll) && menu.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.launcher) { this.launcher = null; this.at = 0; this.selectedKey = null; }
          else if (this.colors) { this.colors = false; this.colorAt = -1; }
          else closeOverlay(props().overlay);
        } else if (e.key === "up" || e.key === "down") {
          this.colorAt = -1;
          const step = e.key === 'down' ? 1 : -1;
          this.at = this.at < 0 ? (step > 0 ? 0 : menu.length-1) : (this.at + step + menu.length) % menu.length;
          this.selectedKey = rowKey(menu[this.at]);
          this.scroll?.scroll_to_item(this.at);
        } else if (this.colors && (e.key === "left" || e.key === "right")) {
          const count = PALETTE.length;
          this.colorAt = this.colorAt < 0 ? (e.key === "right" ? 0 : count - 1)
            : (this.colorAt + (e.key === "right" ? 1 : count - 1)) % count;
        } else if (e.key === "enter") {
          if (this.colors && this.colorAt >= 0) this.chooseColor(PALETTE[this.colorAt][0]);
          else menu[this.at]?.action(cx);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .when(task, el => el.child(div().px(8).py(5).truncate().text_size(11).font_medium().text_color(t.muted)
        .child([this.options.machine,spaces().find(s => s.id === this.options.space)?.name].filter(Boolean).join(' · ') || 'Task')))
      .children(menu.flatMap((item, i) => {
        const color = this.options.menu === 'space' && item.label === "Color";
        const row = h_flex().id(`menu-item-${i}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .when(Boolean(item.tip), el => el.tooltip(item.tip))
          .on_click((_e, cx) => {
            this.at = i;
            this.selectedKey = rowKey(item);
            item.action(cx);
            cx.notify();
          })
          .child(icon(item.icon, 14).text_color(t.muted))
          .child(div().flex_1().truncate().child(item.label))
          .when(Boolean(item.hint), el => el.child(div().flex_none().max_w(112).truncate().text_size(11).text_color(t.muted).child(item.hint)))
          .when(item.checked, el => el.child(icon("check", 14)))
          .when(color, el => el.child(icon(`chevron-${this.colors ? "down" : "right"}`, 11).text_color(t.dim)));
        if (item.separated) return [v_flex().flex_none().child(div().mx(7).my(4).h(1).bg(t.border)).child(row)];
        if (!color || !this.colors) return [row];
        return [row, h_flex().h(33).px(6).gap(3).items_center().children(PALETTE.map(([token, name], j) =>
          h_flex().id(`swatch-${token}`).size(28).items_center().justify_center().rounded(5)
            .tooltip(name).cursor_pointer().hover(s => s.bg(t.hover))
            .when(j === this.colorAt, el => el.bg(t.selected))
            .on_click(() => this.chooseColor(token))
            .child(h_flex().size(16).items_center().justify_center().rounded(4).bg(markFill(t, token))
              .when(token === selected, el => el.child(icon("check", 11).text_color(t.chrome))))))];
      }));
  }
}
