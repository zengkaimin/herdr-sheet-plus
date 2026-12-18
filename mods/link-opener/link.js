// Terminal Cmd/Ctrl-click link handler:
// - Images (.png/.jpg/.webp/.gif/.svg): open inline in a right split pane.
// - Code/text files (with optional :line:col): jump directly in Zed (or Cursor / VS Code).

import { exists, mkdir, readFile, writeFile, readdir, unlink } from "fs/promises";
import { findPreview, liveSlots, splitPreview } from './slots.js';
import { appHome, exec, home, run, window, panes, shared, setShared } from "herdr";

const CACHE_DIR = "link-preview";
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const IMAGE_RE = /\.(png|jpe?g|webp|gif|svg)$/i;
const DIRECT_EXTS = new Set(["png", "jpg", "jpeg", "svg"]);

const clean = (p) => (typeof p === "string" ? p.replace(/\/+$/, "") : "");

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

async function pruneCache(cacheAbs) {
  try {
    const files = await readdir(cacheAbs);
    if (files.length <= 32) return;
    const keep = new Set(Object.values(liveSlots(shared('sheet.previews'),panes())).map(s=>s.cached));
    for (const f of files.slice(0, files.length - 24)) {
      if (keep.has(CACHE_DIR+'/'+f)) continue;
      try { await unlink(`${cacheAbs}/${f}`); } catch {}
    }
  } catch {}
}

async function cachePreviewImage(srcAbs) {
  const m = /\.([a-z0-9]+)$/i.exec(srcAbs);
  const ext = m ? m[1].toLowerCase() : "png";
  const cfgHome = clean(appHome());
  const cacheAbs = `${cfgHome}/${CACHE_DIR}`;
  await mkdir(cacheAbs, { recursive: true });
  await pruneCache(cacheAbs);

  const userHome = clean(home());
  const mac = !window()?.platform || window()?.platform === "macos";

  if (srcAbs.startsWith(`${userHome}/`) && DIRECT_EXTS.has(ext)) {
    try {
      if (!(await exists(srcAbs))) return null;
      const bytes = await readFile(srcAbs);
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return null;
      const outExt = ext === "jpeg" ? "jpg" : ext;
      const rel = `${CACHE_DIR}/${hashBytes(bytes)}.${outExt}`;
      const destAbs = `${cfgHome}/${rel}`;
      if (!(await exists(destAbs))) await writeFile(destAbs, bytes);
      return rel;
    } catch {
      return null;
    }
  }

  if (mac && ext !== "svg") {
    const hash = srcAbs.startsWith(`${userHome}/`)
      ? await readFile(srcAbs).then(b => hashBytes(b)).catch(() => hashString(srcAbs))
      : hashString(`${srcAbs}:${Date.now()}`);
    const rel = `${CACHE_DIR}/${hash}.png`;
    const destAbs = `${cfgHome}/${rel}`;
    if (await exists(destAbs)) return rel;
    try {
      const r = await exec("/usr/bin/sips", ["-s", "format", "png", srcAbs, "--out", destAbs]);
      if (r.code === 0 && (await exists(destAbs))) return rel;
    } catch {}
  }
  return null;
}

async function openInEditor(path, line, column) {
  const target = line ? (column ? `${path}:${line}:${column}` : `${path}:${line}`) : path;
  const attempts = [
    ["/Applications/Zed.app/Contents/MacOS/cli", [target]],
    ["zed", [target]],
    ["cursor", ["-g", target]],
    ["code", ["-g", target]],
  ];
  for (const [cmd, args] of attempts) {
    try {
      const r = await exec(cmd, args, { timeout: 5000 });
      if (r.code === 0) return true;
    } catch {}
  }
  return false;
}

export async function handleLink(click) {
  if (click?.link?.kind !== "file" || !click.link.path || click.source?.machine) return "pass";
  const path = click.link.path;
  if (IMAGE_RE.test(path)) {
    const cached = await cachePreviewImage(path);
    if (!cached) return "pass";
    const tab = click.source?.tab, ps = panes();
    if (!tab || !ps.some(p => p.tab === tab && p.pane === click.source?.pane)) return 'pass';
    const slots = liveSlots(shared('sheet.previews'),ps);
    const hit = findPreview(slots,ps,tab,path);
    if (hit) {
      const [key,slot] = hit;
      setShared('sheet.previews',{...slots,[key]:{...slot,file:path,cached}});
      run('pane.focus',{pane:slot.pane});
    } else splitPreview(tab,click.source.pane,path,cached,ps,run);
    return "handled";
  }
  const opened = await openInEditor(path, click.link.line, click.link.column);
  return opened ? "handled" : "pass";
}
