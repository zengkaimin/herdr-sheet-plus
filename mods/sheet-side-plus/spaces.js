// Workspace spaces adapted from Herdr's shipped spaces mod. Worktrees sit under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. A dot summarizes active agents. Click to
// switch, right-click for its menu, drag to reorder.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exists, readdir, unlink } from "fs/promises";
import { agents, spaces, machines, panes, run, openOverlay, exec, hc, shared, setShared, watchFolder, window, checking, layoutOptions, appHome, home, pickFiles, notify } from "herdr";
import { ICON_CACHE_DIR, ICON_STORAGE_KEY, cleanDir, fileExt, emptyOverrides, readOverridesRaw, writeOverridesRaw, loadIconOverrides, findIconInDir, cacheIconFromFile } from "./icons.js";
import { EMOJI, markFill, projectMark, readable } from './marks.js';
import { spaceHints, compactLabel } from './tasks.js';
import { agentsByMachine, machineState, stateName } from './machines.js';
import { statusCounts } from './agent-ui.js';

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
export function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

function spaceLocations(sp, ps) {
  const spaceByTab = new Map();
  const cwdBySpace = new Map();
  for (const s of sp) for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  // Pane order decides the first live folder, even for a space with multiple tabs.
  for (const pane of ps) {
    const id = spaceByTab.get(pane.tab);
    if (id && pane.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, pane.cwd);
  }
  const locations = sp.map(s => {
    const machine = s.machine ?? null;
    const cwd = cwdBySpace.get(s.id) ?? s.folder;
    return { machine, cwd, key: JSON.stringify([machine, cwd]) };
  });
  return { spaceByTab, locations };
}
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

export const PALETTE = [
  ["ansi6", "Cyan"], ["ansi3", "Yellow"], ["ansi4", "Blue"],
  ["ansi5", "Magenta"], ["ansi2", "Green"], ["ansi1", "Red"],
];
export const DEFAULT_COLOR = PALETTE[0][0];
// Use the active theme's own ANSI palette so letter marks automatically match
// Flexoki, Graphite, Paper, or any custom user theme in both light and dark modes.
const markMode = () => layoutOptions().space_marks ?? "icon";
export function pinnedIds() {
  const raw = shared("space.pins");
  return Array.isArray(raw) ? raw.filter(id => typeof id === "string") : [];
}

export function toggleSpacePin(id) {
  const list = pinnedIds();
  const next = list.includes(id) ? list.filter(x => x !== id) : [...list, id];
  setShared("space.pins", next);
}
function tone(t, status) {
  if (status === "blocked") return t.accent;
  return t[status] ?? t.unknown;
}

export async function coreMachines() {
  const result = await hc(["machine", "ls", "--json"]);
  return result.code === 0 ? (JSON.parse(result.stdout).machines ?? []).filter(m => !m.temporary) : null;
}

export class SpaceList {
  constructor(cx, persist) {
    this.persist = persist;
    this.git = {}; // location key -> { name, branch, ahead, behind, repo, linked, top }, null: not a repo
    this.checked = {}; // location key -> when it was last looked at
    this.unsure = new Set(); // locations git couldn't answer for (a machine away)
    this.pending = new Set(); // locations to look at next
    this.icons = {}; // normalized dir -> cached relative path under appHome(), or null
    this.iconChecked = {}; // normalized dir -> timestamp when last scanned on disk
    this.iconPending = new Set(); // normalized dirs queued for icon scan
    this.iconRefreshing = false;
    this.overrides = emptyOverrides();
    this.overridesChecked = 0;
    this.overridesLoading = false;
    this.handledActionAt = 0;
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its location key at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.lastOnline = new Map();
    this.machinesLoaded = false;
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    if (checking()) return;
    try {
      const saved = JSON.parse(localStorage.getItem(ICON_STORAGE_KEY) ?? "{}");
      if (saved && typeof saved === "object" && !Array.isArray(saved)) this.icons = saved;
    } catch { this.icons = {}; }
    this.refreshOverrides(cx);
    const initialDirs = this.dueIcons(Date.now(), spaces(), panes());
    if (initialDirs.size) this.refreshIcons(initialDirs, cx);
    this.syncMachines(machines(),cx);
    cx.timer.every(15000, cx => { if (window()?.visible) this.refreshMachines(cx); });
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, cx => { if (window()?.visible) this.checkNew(cx); });
    cx.timer.after(6000, cx => this.gcIcons(cx));
  }

  save(key, value) {
    if (this.persist) localStorage.setItem(key, JSON.stringify(value));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces(), ms = machines(), ps = panes();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, ps, ms);
    if (due.size) this.refreshGit(due, cx);
    if (!checking()) {
      this.consumeIconAction(cx);
      const iconDue = this.dueIcons(now, sp, ps);
      if (iconDue.size) this.refreshIcons(iconDue, cx);
      if (window()?.active && now - this.overridesChecked > FALLBACK) this.refreshOverrides(cx);
    }
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now, ms)) cx.notify();
  }

  consumeIconAction(cx) {
    const req = shared("spaces.iconAction");
    if (!req || typeof req !== "object" || !req.at || req.at <= this.handledActionAt) return;
    this.handledActionAt = req.at;
    setShared("spaces.iconAction", null);
    this.performIconAction(req, cx);
  }

  performIconAction({ spaceId, action }, cx) {
    if (checking()) return;
    cx.spawn(async (cx) => {
      const sp = spaces();
      const ps = panes();
      const w = sp.find((s) => s.id === spaceId);
      if (!w) return;
      const dir = cleanDir(place(w, ps));
      const key = JSON.stringify([w.machine ?? null, dir || w.folder]);
      const g = this.git[key] ?? null;
      const top = cleanDir(g?.top);
      const orig = cleanDir(w.folder);
      const userHome = cleanDir(home());

      if (action === "pick") {
        let picked = null;
        try {
          const files = await pickFiles({ prompt: "Choose Icon", multiple: false });
          picked = files?.[0] ?? null;
        } catch (err) {
          notify({ title: "Couldn't open file picker", body: String(err?.message ?? err), level: "error" });
          return;
        }
        if (!picked) return;
        const cached = await cacheIconFromFile(picked, fileExt(picked));
        if (!cached) {
          notify({ title: "Unsupported icon file", body: "Choose an SVG, PNG, JPG, WebP, ICO or ICNS image.", level: "warning" });
          return;
        }
        const doc = await readOverridesRaw();
        doc.bySpace[w.id] = cached;
        if (top && top !== userHome) doc.byFolder[top] = cached;
        await writeOverridesRaw(doc);
      } else if (action === "hide") {
        const doc = await readOverridesRaw();
        doc.bySpace[w.id] = false;
        await writeOverridesRaw(doc);
      } else if (action === "reset") {
        const doc = await readOverridesRaw();
        delete doc.bySpace[w.id];
        delete doc.byName[w.name];
        for (const k of Object.keys(doc.byFolder)) {
          const norm = cleanDir(k.startsWith("~/") ? `${userHome}/${k.slice(2)}` : k);
          if (norm && (norm === dir || norm === top || norm === orig)) delete doc.byFolder[k];
        }
        await writeOverridesRaw(doc);
      }
      this.overrides = await loadIconOverrides();
      this.overridesChecked = Date.now();
      cx.notify();
    });
  }

  gcIcons(cx) {
    if (checking()) return;
    cx.spawn(async () => {
      try {
        const sp = spaces(), ps = panes();
        const activeDirs = new Set();
        for (const s of sp) {
          if (s.machine) continue;
          const cwd = cleanDir(place(s, ps));
          if (cwd) activeDirs.add(cwd);
          const key = JSON.stringify([null, cwd || s.folder]);
          const top = cleanDir(this.git[key]?.top);
          if (top) activeDirs.add(top);
          const orig = cleanDir(s.folder);
          if (orig) activeDirs.add(orig);
        }
        let prunedMap = false;
        for (const k of Object.keys(this.icons)) {
          if (!activeDirs.has(k)) {
            delete this.icons[k];
            delete this.iconChecked[k];
            prunedMap = true;
          }
        }
        if (prunedMap && this.persist) {
          const persist = Object.fromEntries(Object.entries(this.icons).filter(([, v]) => typeof v === "string"));
          localStorage.setItem(ICON_STORAGE_KEY, JSON.stringify(persist));
        }
        const referenced = new Set();
        const addRef = (val) => {
          if (typeof val === "string" && val.startsWith(`${ICON_CACHE_DIR}/`)) referenced.add(val.slice(ICON_CACHE_DIR.length + 1));
        };
        Object.values(this.icons).forEach(addRef);
        Object.values(this.overrides.bySpace ?? {}).forEach(addRef);
        Object.values(this.overrides.byName ?? {}).forEach(addRef);
        Object.values(this.overrides.byFolder ?? {}).forEach(addRef);
        const cacheAbs = `${cleanDir(appHome())}/${ICON_CACHE_DIR}`;
        if (!(await exists(cacheAbs))) return;
        for (const f of await readdir(cacheAbs)) {
          if (!referenced.has(f)) {
            try { await unlink(`${cacheAbs}/${f}`); } catch {}
          }
        }
      } catch {}
      void cx;
    });
  }

  dueIcons(now, sp, ps) {
    const dirs = new Set();
    for (const s of sp) {
      if (s.machine) continue;
      const cwd = cleanDir(place(s, ps));
      if (cwd) dirs.add(cwd);
      const key = JSON.stringify([null, cwd || s.folder]);
      const top = cleanDir(this.git[key]?.top);
      if (top) dirs.add(top);
    }
    const due = new Set();
    for (const d of dirs) {
      const last = this.iconChecked[d] ?? 0;
      if (!last || (window()?.active && now - last > FALLBACK)) due.add(d);
    }
    return due;
  }

  refreshOverrides(cx) {
    if (checking() || this.overridesLoading) return;
    this.overridesLoading = true;
    cx.spawn(async (cx) => {
      try {
        const next = await loadIconOverrides();
        const changed = JSON.stringify(next) !== JSON.stringify(this.overrides);
        this.overrides = next;
        this.overridesChecked = Date.now();
        if (changed) cx.notify();
      } catch {}
      this.overridesLoading = false;
    });
  }

  refreshIcons(dirs, cx) {
    if (checking()) return;
    for (const d of dirs) this.iconPending.add(d);
    if (this.iconRefreshing) return;
    this.iconRefreshing = true;
    cx.spawn(async (cx) => {
      let changed = false;
      while (this.iconPending.size) {
        const batch = [...this.iconPending];
        this.iconPending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, batch.length) }, async () => {
          while (next < batch.length) {
            const dir = batch[next++];
            this.iconChecked[dir] = Date.now();
            const found = await findIconInDir(dir);
            if (this.icons[dir] !== found) {
              this.icons[dir] = found;
              changed = true;
            }
          }
        }));
      }
      if (changed) {
        if (this.persist) {
          try {
            const persist = Object.fromEntries(Object.entries(this.icons).filter(([, v]) => typeof v === "string"));
            localStorage.setItem(ICON_STORAGE_KEY, JSON.stringify(persist));
          } catch {}
        }
        cx.notify();
      }
      this.iconRefreshing = false;
    });
  }

  hasSpaceOverride(w, cwd, g) {
    const dir = cleanDir(cwd);
    const top = cleanDir(g?.top);
    const orig = cleanDir(w.folder);
    if (w.id in (this.overrides.bySpace ?? {})) return true;
    if (w.name in (this.overrides.byName ?? {})) return true;
    return [dir, top, orig].some((d) => d && d in (this.overrides.byFolder ?? {}));
  }

  autoSpaceIcon(w, cwd, g) {
    if (w.named && EMOJI.test(w.name)) return null;
    if (w.machine) return null;
    const dir = cleanDir(cwd);
    const top = cleanDir(g?.top);
    if (dir && typeof this.icons[dir] === "string") return this.icons[dir];
    if (top && top !== dir && typeof this.icons[top] === "string") return this.icons[top];
    return null;
  }

  spaceIcon(w, cwd, g) {
    const dir = cleanDir(cwd);
    const top = cleanDir(g?.top);
    const orig = cleanDir(w.folder);
    if (w.id in (this.overrides.bySpace ?? {})) return this.overrides.bySpace[w.id] || null;
    if (w.name in (this.overrides.byName ?? {})) return this.overrides.byName[w.name] || null;
    for (const d of [dir, top, orig]) {
      if (d && d in (this.overrides.byFolder ?? {})) return this.overrides.byFolder[d] || null;
    }
    return this.autoSpaceIcon(w, cwd, g);
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps, ms) {
    // Moved there: what it knew of that place may be old.
    const { spaceByTab, locations } = spaceLocations(sp, ps);
    const at = Object.fromEntries(sp.map((s, i) => [s.id, locations[i].key]));
    const placeByKey = new Map();
    for (const loc of locations) if (loc.cwd) placeByKey.set(loc.key, loc.machine);
    const keys = new Set(placeByKey.keys());
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const busy = {};
    for (const p of ps) {
      const space = spaceByTab.get(p.tab);
      if (!p.terminal || !space) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[space], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    const returned = new Set();
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) returned.add(m.name);
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      if (active && (this.git[key] || this.unsure.has(key)) && !this.folded.has(machine)
        && now - (this.checked[key] ?? 0) > FALLBACK) due.add(key);
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  syncMachines(slots,cx) {
    const key = JSON.stringify(slots.map(m => m.name).sort());
    if (this.machineKey === key) return;
    this.machineKey = key;
    this.refreshMachines(cx);
  }

  refreshMachines(cx) {
    const request = this.machineRequest = {};
    cx.spawn(async cx => {
      try {
        const known = await coreMachines();
        if (this.machineRequest !== request) return;
        if (known) {
          this.machines = known;
          this.machinesLoaded = true;
          // Another version may have re-paired the machine while this store was inactive.
          let repaired = false;
          for (const machine of known) {
            if (machine.state !== "connected" || !Object.hasOwn(this.reconnecting, machine.name)) continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) this.save("machines.reconnecting", this.reconnecting);
        }
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    this.save("machines.reconnecting", this.reconnecting);
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          this.save("machines.reconnecting", this.reconnecting);
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        this.save("machines.folded", [...this.folded]);
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      this.save("machines.reconnecting", this.reconnecting);
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository|不是\s*git\s*(仓库|倉庫|版本库|版本庫)/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git`, top };
      this.git[key] = info;
      if (!on) {
        this.watch(repo, cx);
        const normTop = cleanDir(top);
        if (normTop && !(normTop in this.iconChecked)) this.refreshIcons([normTop], cx);
      }
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    const ps = panes();
    const cwd = place(w, ps);
    const key = JSON.stringify([w.machine ?? null, cwd]);
    const g = this.git[key] ?? null;
    const hasOverride = this.hasSpaceOverride(w, cwd, g);
    const hasAutoIcon = Boolean(this.autoSpaceIcon(w, cwd, g));
    const pinned = pinnedIds().includes(w.id);
    openOverlay({
      mod: "sheet-side-plus",
      kind: "popup",
      width: 216,
      height: 360,
      props: { menu: "space", space: w.id, hasOverride, hasAutoIcon, pinned },
    });
  }

  orderingDue(now, ms) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => ms.some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(sp, ms) {
    const { locations } = spaceLocations(sp, panes());
    const now = Date.now();
    const pins = new Set(pinnedIds());
    const list = sp.map((w, i) => {
      const key = locations[i].key;
      const g = this.git[key] ?? null;
      if (!this.shown.has(w.id) && (key in this.git || now - (this.born[w.id] ??= now) > 1500))
        this.shown.add(w.id);
      return { w, i, g, icon: shared("space.icons")?.[w.id], pinned: pins.has(w.id) };
    });
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const worktrees = new Map();
    for (const r of list) {
      if (!nested(r)) continue;
      if (!worktrees.has(r.g.repo)) worktrees.set(r.g.repo, []);
      worktrees.get(r.g.repo).push({ ...r, tree: true });
    }
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: false });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      for (const k of worktrees.get(r.g.repo) ?? []) out.push(k);
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, ms]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(now, ms)) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return this.sortPinned(out.filter(r => this.shown.has(r.w.id)));
  }

  // Lift pinned spaces (with any nested worktrees attached) to the top of each machine block
  // purely for display, without mutating core space order when unpinning.
  sortPinned(rows) {
    const clusters = [];
    for (const r of rows) {
      if (!r.tree || !clusters.length) clusters.push([r]);
      else clusters[clusters.length - 1].push(r);
    }
    const pinned = clusters.filter(c => c[0].pinned);
    if (!pinned.length) return rows;
    const byMachine = new Map();
    for (const c of clusters) {
      const m = c[0].w.machine ?? null;
      if (!byMachine.has(m)) byMachine.set(m, { pinned: [], rest: [] });
      byMachine.get(m)[c[0].pinned ? "pinned" : "rest"].push(c);
    }
    const result = [];
    for (const { pinned: p, rest } of byMachine.values()) {
      for (const c of p) result.push(...c);
      for (const c of rest) result.push(...c);
    }
    return result;
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed, sp, ms, colors, width = 268) {
    const rows = this.ordered(sp, ms);
    const hints = spaceHints(sp);
    let pinnedCluster;
    for (const r of rows) {
      r.hint = hints.get(r.w.id);
      // Attach the separator to the first unpinned row, not to list indexes.
      if (!r.tree) {
        r.divider = !r.pinned && pinnedCluster === (r.w.machine ?? null);
        pinnedCluster = r.pinned ? r.w.machine ?? null : undefined;
      }
    }
    const fromIndex = this.pressed === null ? -1 : sp.findIndex(s => s.id === this.pressed);
    const draw = r => {
      const fill = markFill(t, colors[r.w.id]);
      return collapsed ? this.compact(r, t, fill) : this.row(r, t, fill, fromIndex, sp);
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine), ...ms.map(m => m.name), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)].filter(Boolean))].sort();
    const loading = m => {
      const layout = ms.find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || sp.some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex(r => r.w.active);
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    const tasks = agentsByMachine(sp,agents());
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const state = machineState(m,ms,machine);
      const connected = state === 'ready';
      const rebuilt = !connected && (this.rebuilt(machine) || !!repair);
      const pairKey = rebuilt ? JSON.stringify([m,machine.target,machine.via,machine.session,machine.why]) : null;
      const login = state === 'login' ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const live = tasks.get(m) ?? [];
      if (m && connected) this.lastOnline.set(m,{at:Date.now(),names:mine.map(r => r.w.name)});
      const prev = !connected && this.lastOnline.get(m);
      const lastSeen = prev ? 'Last seen ' + new Date(prev.at).toLocaleString() : '';
      const summary = ['blocked','done','working'].map((status,i) => {
        const n = live.filter(a => a.status === status).length;
        return n && n+' '+['waiting','done','working'][i];
      }).filter(Boolean).join(' · ');
      const tip = [m || 'This computer',stateName[state],connected && summary,lastSeen,prev?.names?.join(', '),
        login && 'Click to manage login'].filter(Boolean).join('\n');
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .tooltip(tip).text_color(readable(t.muted,t.chrome,t.foreground))
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (!connected && !rebuilt) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          this.save("machines.folded", [...this.folded]);
          cx.notify();
        })
        .when(connected && machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().when(collapsed, e => e.size(6).rounded_full().bg(t.working))
          .when(!collapsed, e => e.text_color(readable(t.working,t.chrome,t.foreground)).child('Stops on logout'))
          .tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); })))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().min_w(0).truncate().font_medium().child(m ?? "This computer"))
          .when(connected && live.length && width >= 200 && machine?.keeps_running_after_logout !== false, el => el.child(
            statusCounts(t,live,'machine-'+(m ?? ''),() => machineState(m,machines()) === 'ready'
              ? agentsByMachine(spaces(),agents()).get(m) ?? [] : [],width >= 290 ? 3 : width >= 240 ? 2 : 1)))
          .when(!connected && !rebuilt, el => el.child(div().flex_none().child(stateName[state])))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.working : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "The core changed. Re-pairing forgets the old connection and adds this machine again.")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                if (repair?.busy) return;
                if (this.confirmPair === pairKey) { this.confirmPair = null; this.reconnect(machine,cx); }
                else {
                  this.confirmPair = pairKey;
                  cx.timer.after(8000,cx => { if (this.confirmPair === pairKey) { this.confirmPair = null; cx.notify(); } });
                  cx.notify();
                }
              })
              .child(repair?.busy ? "Connecting…" : this.confirmPair === pairKey ? 'Confirm' : 'Re-pair…'))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = () => h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) {
        const prompt = this.confirmPair === pairKey ? [div().px(8).pb(5).text_size(11).text_color(t.foreground)
          .child('Forget the old connection and pair '+m+' again?')] : [];
        before += 1 + prompt.length;
        return [head,...prompt];
      }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.working).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      if (prev && !collapsed && !login) guidance.push(div().px(8).pb(4).text_size(11).truncate()
        .text_color(readable(t.muted,t.chrome,t.foreground)).tooltip(tip).child(lastSeen));
      const items = [cell(head), ...guidance, ...(folded || !connected || rebuilt ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty())])];
      const first = folded || !connected || rebuilt ? -1 : mine.findIndex(r => r.w.active);
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t, hint) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = hint === raw || same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, compactLabel(branch,16)].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).max_w(110).truncate().tooltip([repo,branch].filter(Boolean).join(' · ')).child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().child(`\u2193${g.behind}`)));
  }

  row({ w, i, g, tree, icon, pinned, hint, divider }, t, fill, fromIndex, sp) {
    const status = {blocked:'Waiting',done:'Done',working:'Working'}[w.status];
    const on = w.active;
    const emoji = EMOJI.exec(w.name)?.[0];
    const mode = markMode();
    const showProjectIcon = mode === "icon" && Boolean(icon);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(tree ? 28 : 30)
      .when(!!divider, el => el.mt(7).child(div().absolute().top(-4).left(8).right(8).h(1).bg(t.border)))
      .tooltip([w.name,hint,w.machine,w.folder,status].filter(Boolean).join(' · '))
      .flex_none()
      .justify_center()
      .rounded(7)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        const source = sp.find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree, el => el.child(projectMark(w.id,w.name,t,18,fill)))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(on ? t.foreground : readable(t.muted,t.chrome,t.foreground)).child(emoji && !tree && !showProjectIcon ? w.name.slice(emoji.length).trimStart() : w.name))
          .when(!!hint, el => el.child(div().min_w(18).max_w(70).truncate().text_size(11).font_medium()
            .text_color(readable(t.muted,on ? t.selected : t.chrome,t.foreground)).child(hint)))
          .child(g ? this.gitTail(g, tree, w.name, t, hint) : div().flex_1())
          .when(!!status, el => el.child(div().size(6).flex_none().rounded_full().bg(tone(t,w.status))))
          .when(Boolean(pinned) && !tree, el => el.child(
            div().id(`unpin-${w.id}`).p(2).rounded(4).flex_none().text_color(t.dim).opacity(0.7)
              .hover(s => s.opacity(1).bg(t.hover).text_color(t.foreground)).cursor_pointer()
              .tooltip("Pinned · click to unpin")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { cx.stop_propagation(); toggleSpacePin(w.id); cx.notify(); })
              .child(svg("mods/workspace-chrome/pin.svg").size(11)),
          )),
      );
  }

  compact({ w, hint }, t, fill) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .tooltip([w.machine,w.name,hint,w.status].filter(Boolean).join(' · '))
      .child(projectMark(w.id,w.name,t,18,fill))
      .when(!!w.status && w.status !== 'idle', el => el.child(div().absolute().right(2).size(5).rounded_full().bg(tone(t,w.status)))));
  }

  syncSharedIcons(sp) {
    const { locations } = spaceLocations(sp, panes());
    const next = {};
    const ids = shared("sheet.projectIds") ?? {};
    for (let i = 0; i < sp.length; i++) {
      const w = sp[i];
      const g = this.git[locations[i].key] ?? null;
      const ic = this.spaceIcon(w, locations[i].cwd, g);
      const value = w.id in (this.overrides.bySpace ?? {}) ? ic : next[ids[w.id]] ?? ic;
      if (value) next[w.id] = value;
    }
    const prev = shared("space.icons");
    if (JSON.stringify(prev ?? {}) !== JSON.stringify(next)) setShared("space.icons", next);
  }

  rows(t, collapsed, sp, width) {
    const ms = machines();
    const colors = { ...(shared("space.colors") ?? {}) };
    let changed = false;
    const allReady = sp.length && this.machinesLoaded && ms.length && ms.every(m => m.layout === "ready")
      && this.machines.every(m => m.state === "connected" && ms.some(slot => slot.name === m.name));
    // Absent spaces can be on a machine whose layout has not loaded yet.
    if (allReady) {
      const ids = new Set(sp.map(p => p.id));
      for (const id of Object.keys(colors)) {
        if (ids.has(id)) continue;
        delete colors[id];
        changed = true;
      }
      const pins = pinnedIds();
      const keptPins = pins.filter(id => ids.has(id));
      if (keptPins.length !== pins.length) setShared("space.pins", keptPins);
    }
    const counts = new Map(PALETTE.map(([token]) => [token, 0]));
    for (const color of Object.values(colors)) if (counts.has(color)) counts.set(color, counts.get(color) + 1);
    for (const p of sp) {
      if (colors[p.id] || p.name === "~") continue;
      let color = DEFAULT_COLOR;
      for (const [token, count] of counts) if (count < counts.get(color)) color = token;
      colors[p.id] = color;
      counts.set(color, counts.get(color) + 1);
      changed = true;
    }
    // Reuse the first workspace's color for the same checkout, never across worktrees.
    const roots = {}, primary = new Map();
    const { locations } = spaceLocations(sp, panes());
    for (const [i,w] of sp.entries()) {
      const top = this.git[locations[i].key]?.top;
      if (!top) continue;
      const key = JSON.stringify([w.machine ?? null, top]);
      const id = primary.get(key) ?? w.id;
      primary.set(key,id);
      roots[w.id] = id;
      if (colors[id] && colors[w.id] !== colors[id]) { colors[w.id] = colors[id]; changed = true; }
    }
    if (!checking() && JSON.stringify(roots) !== JSON.stringify(shared('sheet.projectIds') ?? {})) setShared('sheet.projectIds',roots);
    if (changed) setShared("space.colors", colors);
    if (!checking()) this.syncSharedIcons(sp);
    return this.grouped(t, collapsed, sp, ms, colors, width);
  }
}
