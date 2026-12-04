// Workspace spaces: stable colored avatars, worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { exists, mkdir, readFile, writeFile, readdir, unlink } from "fs/promises";
import { spaces, machines, panes, run, openOverlay, closeOverlay, props, keys, settings, pickFiles, nextCommand, notify, exec, hc, theme, shared, setShared, watchFolder, window, layout, appHome, home, checking } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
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

// Project icons: auto-discovered from standard favicon/app-icon locations in each
// space's live directory (or git repo root) and cached under ~/.config/herdr-app/space-icons/
// so GPUI's image() can load them without triggering mod hot-reloads.
const ICON_CACHE_DIR = "space-icons";
const ICON_STORAGE_KEY = "spaces.icons.v1";
const ICON_OVERRIDES_FILE = "space-icons.json";
const MAX_ICON_BYTES = 4 * 1024 * 1024;
const SVG_CANDIDATES = [
  ".herdr-icon.svg",
  "public/favicon.svg",
  "apps/web/public/favicon.svg",
  "apps/web/public/brand/favicon.svg",
  "public/brand/favicon.svg",
  "app/icon.svg",
  "src/app/icon.svg",
  "apps/web/src/app/icon.svg",
  "apps/web/app/icon.svg",
  "public/icon.svg",
  "apps/web/public/icon.svg",
  "static/favicon.svg",
  "static/icon.svg",
  "assets/favicon.svg",
  "assets/icon.svg",
  "public/brand/icon.svg",
  "apps/web/public/brand/icon.svg",
  "favicon.svg",
  "icon.svg",
];
const RASTER_CANDIDATES = [
  ".herdr-icon.png",
  "public/favicon.png",
  "apps/web/public/favicon.png",
  "public/apple-touch-icon.png",
  "apps/web/public/apple-touch-icon.png",
  "app/icon.png",
  "src/app/icon.png",
  "app/apple-icon.png",
  "src/app/apple-icon.png",
  "apps/web/src/app/icon.png",
  "apps/web/app/icon.png",
  "public/icon.png",
  "apps/web/public/icon.png",
  "public/android-chrome-192x192.png",
  "apps/web/public/android-chrome-192x192.png",
  "public/favicon-48x48.png",
  "public/favicon-32x32.png",
  "apps/web/public/favicon-48x48.png",
  "apps/web/public/favicon-32x32.png",
  "static/favicon.png",
  "static/apple-touch-icon.png",
  "static/icon.png",
  "src-tauri/icons/128x128.png",
  "src-tauri/icons/32x32.png",
  "src-tauri/icons/icon.png",
  "apps/native/assets/images/icon-medium.png",
  "apps/native/assets/images/icon.png",
  "assets/images/icon.png",
  "assets/images/favicon.png",
  "assets/favicon.png",
  "assets/icon.png",
  "build/icon.png",
  "resources/icon.png",
  "public/brand/favicon.png",
  "public/brand/icon.png",
  "apps/web/public/brand/favicon.png",
  "apps/web/public/brand/icon.png",
  "favicon.png",
  "apple-touch-icon.png",
  "icon.png",
];
const CONVERT_CANDIDATES = [
  ".herdr-icon.webp",
  ".herdr-icon.ico",
  "public/favicon.webp",
  "public/icon.webp",
  "apps/web/public/favicon.webp",
  "apps/web/public/icon.webp",
  "public/favicon.ico",
  "apps/web/public/favicon.ico",
  "src/app/favicon.ico",
  "app/favicon.ico",
  "apps/web/src/app/favicon.ico",
  "apps/web/app/favicon.ico",
  "static/favicon.ico",
  "favicon.ico",
];
const DIRECT_RASTER_EXTS = new Set(["png", "jpg", "jpeg"]);
const SIPS_CONVERT_EXTS = new Set(["ico", "webp", "icns", "heic", "tiff", "tif", "bmp", "gif"]);

const cleanDir = (p) => (typeof p === "string" ? p.replace(/\/+$/, "") : "");

function hashBytes(bytes) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ b, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

function hashString(str) {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff;
  return hashBytes(bytes);
}

function isPng(bytes) {
  return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

// Extracts the largest embedded PNG frame from a Windows .ico container in pure JS
// (0.1 ms, zero subprocesses) when present; returns null for classic BMP/DIB .ico files.
function extractPngFromIco(bytes) {
  if (isPng(bytes)) return bytes;
  if (bytes.length < 22 || bytes[0] !== 0 || bytes[1] !== 0 || bytes[2] !== 1 || bytes[3] !== 0) return null;
  const count = bytes[4] | (bytes[5] << 8);
  let best = null;
  let bestArea = -1;
  for (let i = 0; i < count && 6 + (i + 1) * 16 <= bytes.length; i++) {
    const e = 6 + i * 16;
    const w = bytes[e] || 256;
    const h = bytes[e + 1] || 256;
    const size = (bytes[e + 8] | (bytes[e + 9] << 8) | (bytes[e + 10] << 16) | (bytes[e + 11] << 24)) >>> 0;
    const offset = (bytes[e + 12] | (bytes[e + 13] << 8) | (bytes[e + 14] << 16) | (bytes[e + 15] << 24)) >>> 0;
    if (!size || offset + size > bytes.length) continue;
    const slice = bytes.subarray(offset, offset + size);
    if (isPng(slice) && w * h > bestArea) {
      best = slice;
      bestArea = w * h;
    }
  }
  return best;
}

function decodeUtf8(bytes) {
  if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(bytes);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function inspectSvg(bytes) {
  const head = decodeUtf8(bytes.subarray(0, Math.min(bytes.length, 4096)));
  if (!/<svg[\s>]/i.test(head)) return { valid: false, adaptive: false };
  const full = bytes.length <= 4096 ? head : decodeUtf8(bytes);
  // SVGs relying on <style> / currentColor / prefers-color-scheme can render
  // poorly in static rasterizers; prefer a crisp sibling PNG when available.
  const adaptive = /<style\b/i.test(full) || /currentColor/i.test(full);
  return { valid: true, adaptive };
}

function fileExt(path) {
  const m = /\.([a-z0-9]+)$/i.exec(path);
  return m ? m[1].toLowerCase() : "png";
}

async function cacheIconBytes(bytes, ext) {
  const baseDir = cleanDir(appHome());
  const cacheDir = `${baseDir}/${ICON_CACHE_DIR}`;
  await mkdir(cacheDir, { recursive: true });
  const rel = `${ICON_CACHE_DIR}/${hashBytes(bytes)}.${ext}`;
  const abs = `${baseDir}/${rel}`;
  if (!(await exists(abs))) await writeFile(abs, bytes);
  return rel;
}

async function convertWithSips(srcAbs, hashHex) {
  if (window()?.platform && window()?.platform !== "macos") return null;
  const baseDir = cleanDir(appHome());
  const cacheDir = `${baseDir}/${ICON_CACHE_DIR}`;
  const rel = `${ICON_CACHE_DIR}/${hashHex}.png`;
  const destAbs = `${baseDir}/${rel}`;
  if (await exists(destAbs)) return rel;
  await mkdir(cacheDir, { recursive: true });
  try {
    const r = await exec("/usr/bin/sips", ["-s", "format", "png", "-Z", "128", srcAbs, "--out", destAbs]);
    if (r.code === 0 && (await exists(destAbs))) return rel;
  } catch {}
  return null;
}

async function cacheIconFromFile(abs, ext) {
  const userHome = cleanDir(home());
  if (abs.startsWith(`${userHome}/`)) {
    try {
      if (!(await exists(abs))) return null;
      const bytes = await readFile(abs);
      if (!bytes.length || bytes.length > MAX_ICON_BYTES) return null;
      if (ext === "svg") {
        return inspectSvg(bytes).valid ? await cacheIconBytes(bytes, "svg") : null;
      }
      if (ext === "ico") {
        const embedded = extractPngFromIco(bytes);
        if (embedded) return await cacheIconBytes(embedded, "png");
        return await convertWithSips(abs, hashBytes(bytes));
      }
      if (DIRECT_RASTER_EXTS.has(ext)) return await cacheIconBytes(bytes, ext === "jpeg" ? "jpg" : ext);
      if (SIPS_CONVERT_EXTS.has(ext)) return await convertWithSips(abs, hashBytes(bytes));
      return await cacheIconBytes(bytes, ext);
    } catch {
      return null;
    }
  }
  // Picked files outside $HOME (e.g. /Applications or mounted volumes): convert via sips.
  if (ext === "svg") return null;
  return await convertWithSips(abs, hashString(`${abs}:${Date.now()}`));
}

async function resolveIconSpec(spec) {
  if (spec === null || spec === false || spec === "") return false;
  if (typeof spec !== "string") return null;
  const userHome = cleanDir(home());
  const cfgHome = cleanDir(appHome());
  if (!spec.startsWith("/") && !spec.startsWith("~/")) {
    const rel = spec.replace(/^\/+/, "");
    try {
      if (await exists(`${cfgHome}/${rel}`)) return rel;
    } catch {}
    return null;
  }
  const abs = spec.startsWith("~/") ? `${userHome}/${spec.slice(2)}` : spec;
  return await cacheIconFromFile(abs, fileExt(abs));
}

async function findIconInDir(dir) {
  const root = cleanDir(dir);
  const userHome = cleanDir(home());
  if (!root || root === userHome || !root.startsWith(`${userHome}/`)) return null;
  let fallbackSvg = null;
  for (const rel of SVG_CANDIDATES) {
    const abs = `${root}/${rel}`;
    try {
      if (!(await exists(abs))) continue;
      const bytes = await readFile(abs);
      if (!bytes.length || bytes.length > MAX_ICON_BYTES) continue;
      const check = inspectSvg(bytes);
      if (!check.valid) continue;
      if (!check.adaptive) return await cacheIconBytes(bytes, "svg");
      fallbackSvg ??= bytes;
    } catch {}
  }
  for (const rel of RASTER_CANDIDATES) {
    const abs = `${root}/${rel}`;
    try {
      if (!(await exists(abs))) continue;
      const bytes = await readFile(abs);
      if (!bytes.length || bytes.length > MAX_ICON_BYTES) continue;
      return await cacheIconBytes(bytes, fileExt(rel));
    } catch {}
  }
  if (fallbackSvg) return await cacheIconBytes(fallbackSvg, "svg");
  for (const rel of CONVERT_CANDIDATES) {
    const abs = `${root}/${rel}`;
    try {
      if (!(await exists(abs))) continue;
      const converted = await cacheIconFromFile(abs, fileExt(rel));
      if (converted) return converted;
    } catch {}
  }
  return null;
}

const emptyOverrides = () => ({ bySpace: {}, byName: {}, byFolder: {} });

async function readOverridesRaw() {
  const abs = `${cleanDir(appHome())}/${ICON_OVERRIDES_FILE}`;
  try {
    if (!(await exists(abs))) return emptyOverrides();
    const raw = JSON.parse(await readFile(abs, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyOverrides();
    if ("bySpace" in raw || "byName" in raw || "byFolder" in raw) {
      return {
        bySpace: raw.bySpace && typeof raw.bySpace === "object" ? { ...raw.bySpace } : {},
        byName: raw.byName && typeof raw.byName === "object" ? { ...raw.byName } : {},
        byFolder: raw.byFolder && typeof raw.byFolder === "object" ? { ...raw.byFolder } : {},
      };
    }
    const doc = emptyOverrides();
    for (const [k, v] of Object.entries(raw)) {
      if (k.startsWith("sp") && /^sp[0-9a-f]{20,}$/i.test(k)) doc.bySpace[k] = v;
      else if (k.startsWith("/") || k.startsWith("~/")) doc.byFolder[k] = v;
      else doc.byName[k] = v;
    }
    return doc;
  } catch {
    return emptyOverrides();
  }
}

async function writeOverridesRaw(doc) {
  const abs = `${cleanDir(appHome())}/${ICON_OVERRIDES_FILE}`;
  const out = {};
  if (Object.keys(doc.bySpace ?? {}).length) out.bySpace = doc.bySpace;
  if (Object.keys(doc.byName ?? {}).length) out.byName = doc.byName;
  if (Object.keys(doc.byFolder ?? {}).length) out.byFolder = doc.byFolder;
  if (!Object.keys(out).length) {
    try { if (await exists(abs)) await unlink(abs); } catch {}
    return;
  }
  await writeFile(abs, `${JSON.stringify(out, null, 2)}\n`);
}

async function loadIconOverrides() {
  const doc = await readOverridesRaw();
  const out = emptyOverrides();
  const userHome = cleanDir(home());
  for (const [k, v] of Object.entries(doc.bySpace)) {
    const resolved = await resolveIconSpec(v);
    if (resolved !== null) out.bySpace[k] = resolved;
  }
  for (const [k, v] of Object.entries(doc.byName)) {
    const resolved = await resolveIconSpec(v);
    if (resolved !== null) out.byName[k] = resolved;
  }
  for (const [k, v] of Object.entries(doc.byFolder)) {
    const norm = cleanDir(k.startsWith("~/") ? `${userHome}/${k.slice(2)}` : k);
    const resolved = await resolveIconSpec(v);
    if (resolved !== null) out.byFolder[norm] = resolved;
  }
  return out;
}

// Space checkout kind for the right-click context menu ("main", "linked", or null).
async function spaceCheckout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

function menuShortcut(name, args) {
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return k ? k.keys : "";
}

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    if (props()?.spaceMenu) {
      this.menuAt = 0;
      this.menuGit = null;
      this.menuHandle = cx.focus_handle();
      this.menuHandle.focus();
      if (checking()) return;
      const space = spaces().find((s) => s.id === props()?.spaceMenu);
      const folder = space && place(space, panes());
      if (folder) {
        cx.spawn(async (cx) => {
          this.menuGit = await spaceCheckout(folder, space.machine).catch(() => null);
          cx.notify();
        });
      }
      return;
    }
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked, top }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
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
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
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
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
    // Run a one-shot cache cleanup after startup git & icon scans have settled.
    cx.timer.after(6000, (cx) => this.gcIcons(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "iconAction") this.consumeIconAction(cx);
      }
    });
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    const ps = panes();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, ps);
    if (due.size) this.refreshGit(due, cx);
    if (!checking()) {
      this.consumeIconAction(cx);
      const iconDue = this.dueIcons(now, sp, ps);
      if (iconDue.size) this.refreshIcons(iconDue, cx);
      if (window()?.active && now - this.overridesChecked > FALLBACK) this.refreshOverrides(cx);
    }
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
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
      const g = this.git[where(w, ps)] ?? null;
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
        const sp = spaces();
        const ps = panes();
        const activeDirs = new Set();
        for (const s of sp) {
          if (s.machine) continue;
          const cwd = cleanDir(place(s, ps));
          if (cwd) activeDirs.add(cwd);
          const top = cleanDir(this.git[where(s, ps)]?.top);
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
        if (prunedMap) {
          const persist = Object.fromEntries(Object.entries(this.icons).filter(([, v]) => typeof v === "string"));
          localStorage.setItem(ICON_STORAGE_KEY, JSON.stringify(persist));
        }
        const referenced = new Set();
        const addRef = (val) => {
          if (typeof val === "string" && val.startsWith(`${ICON_CACHE_DIR}/`)) {
            referenced.add(val.slice(ICON_CACHE_DIR.length + 1));
          }
        };
        Object.values(this.icons).forEach(addRef);
        Object.values(this.overrides.bySpace ?? {}).forEach(addRef);
        Object.values(this.overrides.byName ?? {}).forEach(addRef);
        Object.values(this.overrides.byFolder ?? {}).forEach(addRef);
        const cacheAbs = `${cleanDir(appHome())}/${ICON_CACHE_DIR}`;
        if (!(await exists(cacheAbs))) return;
        const files = await readdir(cacheAbs);
        for (const f of files) {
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
      const top = cleanDir(this.git[where(s, ps)]?.top);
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
        try {
          const persist = Object.fromEntries(Object.entries(this.icons).filter(([, v]) => typeof v === "string"));
          localStorage.setItem(ICON_STORAGE_KEY, JSON.stringify(persist));
        } catch {}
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
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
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
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window()?.active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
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
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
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
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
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
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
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
    const g = this.git[where(w, ps)] ?? null;
    const hasOverride = this.hasSpaceOverride(w, cwd, g);
    const hasAutoIcon = Boolean(this.autoSpaceIcon(w, cwd, g));
    openOverlay({
      mod: "spaces-icons",
      kind: "popup",
      width: 200,
      height: 320,
      props: { spaceMenu: w.id, hasOverride, hasAutoIcon },
    });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => {
      const g = this.git[where(w, ps)] ?? null;
      return { w, i, g, icon: this.spaceIcon(w, place(w, ps), g) };
    });
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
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
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    const draw = (r) => (collapsed ? this.compact(r, t) : this.row(r, t));
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex(r => r.w.active);
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = folded ? -1 : mine.findIndex(r => r.w.active);
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  iconTile(icon, t) {
    const ring = settings()?.dark ? "#ffffff22" : "#00000018";
    return div()
      .relative()
      .size(18)
      .flex_none()
      .rounded(5)
      .overflow_hidden()
      .bg(t.surface)
      .child(image(icon).size(18).rounded(5))
      .child(div().absolute().top(0).left(0).size(18).rounded(5).border_1().border_color(ring));
  }

  avatar(w, icon, fill, t) {
    if (icon) return this.iconTile(icon, t);
    return h_flex()
      .size(18)
      .flex_none()
      .rounded(5)
      .bg(fill)
      .items_center()
      .justify_center()
      .text_size(10.5)
      .font_bold()
      .text_color("#ffffff")
      .child(spaceAvatar(w.name));
  }

  row({ w, i, g, tree, icon }, t) {
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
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
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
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
          .when(!tree, el => el.child(this.avatar(w, icon, fill, t)))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.foreground).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1()),
      );
  }

  compact({ w, i, icon }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .tooltip(w.name)
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .when(Boolean(icon), el => el.child(this.iconTile(icon, t)))
      .when(!icon, el => el.child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1))))
      .child(div().absolute().right(icon ? 3 : 5).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  spaceMenuItems() {
    const p = props() ?? {};
    const id = p.spaceMenu;
    return [
      { label: "Rename", icon: "mods/workspace-chrome/square-pen.svg", kind: "cmd", command: "space.rename", args: { id } },
      { label: "Set icon…", icon: "mods/spaces-icons/image.svg", kind: "icon", action: "pick" },
      ...(p.hasOverride
        ? [{ label: "Reset icon", icon: "mods/spaces-icons/rotate-ccw.svg", kind: "icon", action: "reset" }]
        : p.hasAutoIcon
          ? [{ label: "Hide icon", icon: "mods/spaces-icons/eye-off.svg", kind: "icon", action: "hide" }]
          : []),
      ...(this.menuGit
        ? [
            { label: "New worktree", icon: "mods/workspace-chrome/git-branch.svg", kind: "worktree", args: { space: id, action: "new" }, sep: true },
            { label: "Open worktree", icon: "mods/workspace-chrome/git-branch.svg", kind: "worktree", args: { space: id, action: "open" } },
          ]
        : []),
      ...(this.menuGit === "linked"
        ? [{ label: "Remove worktree", icon: "mods/workspace-chrome/git-branch.svg", kind: "worktree", args: { space: id, action: "remove" } }]
        : []),
      { label: "Close", icon: "mods/workspace-chrome/x.svg", kind: "cmd", command: "space.close", args: { id }, sep: true },
    ];
  }

  chooseMenuItem(it) {
    if (!it) return;
    const p = props() ?? {};
    closeOverlay(p.overlay);
    if (it.kind === "icon") {
      setShared("spaces.iconAction", { spaceId: p.spaceMenu, action: it.action, at: Date.now() });
      run("spaces-icons.iconAction");
    } else if (it.kind === "worktree") {
      openOverlay({
        mod: "worktree",
        kind: "dialog",
        ...(it.args.action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }),
        props: it.args,
      });
    } else {
      run(it.command, it.args);
    }
  }

  spaceMenuRender(t) {
    const list = this.spaceMenuItems();
    this.menuAt = Math.max(0, Math.min(this.menuAt ?? 0, list.length - 1));
    return v_flex()
      .id("space-menu")
      .track_focus(this.menuHandle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.menuAt = (this.menuAt + 1) % list.length;
        else if (e.key === "up") this.menuAt = (this.menuAt + list.length - 1) % list.length;
        else if (e.key === "enter") this.chooseMenuItem(list[this.menuAt]);
        else if (e.key === "escape") closeOverlay(props()?.overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            .when(Boolean(it.sep) && i > 0, (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(
              h_flex()
                .id(`smi-${i}`)
                .h(31)
                .px(8)
                .gap(9)
                .rounded(7)
                .items_center()
                .justify_between()
                .text_color(t.foreground)
                .when(i === this.menuAt, (el) => el.bg(t.selected))
                .hover((s) => s.bg(t.hover))
                .on_click(() => this.chooseMenuItem(it))
                .child(svg(it.icon).size(14).flex_none().text_color(t.muted))
                .child(div().flex_1().child(it.label))
                .child(div().text_size(11).text_color(t.dim).child(it.kind === "cmd" ? menuShortcut(it.command, it.args) : "")),
            ),
        ),
      );
  }

  syncSharedIcons(sp) {
    const ps = panes();
    const next = {};
    for (const w of sp) {
      const g = this.git[where(w, ps)] ?? null;
      const ic = this.spaceIcon(w, place(w, ps), g);
      if (ic) next[w.id] = ic;
    }
    const prev = shared("space.icons");
    if (JSON.stringify(prev ?? {}) !== JSON.stringify(next)) {
      setShared("space.icons", next);
    }
  }

  render() {
    const t = theme();
    if (props()?.spaceMenu) return this.spaceMenuRender(t);
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    if (!checking()) this.syncSharedIcons(sp);
    const list = this.grouped(t, collapsed);
    // Bring the active space into view when it, or its place in the list, changes; a row already in view stays put.
    const active = sp.find(p => p.active)?.id;
    if (active !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child("Spaces"))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        // A block above (another mod's) growing, or the window resizing, shrinks this list and can push the active space out.
        .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .children(list));
  }
}
