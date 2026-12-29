// Terminal Cmd/Ctrl-click link handler:
// - Images open in a reusable split pane. Remote SVG is shown as source.
// - Open local code in an editor. Remote code stays in a read-only dialog.

import { exists, mkdir, readFile, writeFile, readdir, unlink } from "fs/promises";
import { findPreview, retainedSlots, splitPreview } from './slots.js';
import { remotePath, remoteImage } from './remote.js';
import { appHome, exec, home, run, window, panes, machines, spaces, shared, setShared, openOverlay, notify } from "herdr";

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
    const keep = new Set(Object.values(retainedSlots(shared('sheet.previews'),panes(),machines())).map(s=>s.cached));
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
    const tmp = cacheAbs+'/convert-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'.png';
    try {
      const r = await exec("/usr/bin/sips", ["-s", "format", "png", srcAbs, "--out", tmp]);
      if (r.code !== 0) return null;
      const bytes = await readFile(tmp);
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return null;
      const rel = CACHE_DIR+'/'+hashBytes(bytes)+'.png';
      const dest = cfgHome+'/'+rel;
      if (!(await exists(dest))) await writeFile(dest,bytes);
      return rel;
    } finally { try { await unlink(tmp); } catch {} }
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

async function cacheRemote(machine,file) {
  const {bytes,ext} = await remoteImage(machine,file,exec);
  const dir = clean(appHome())+'/'+CACHE_DIR;
  await mkdir(dir,{recursive:true});
  await pruneCache(dir);
  const name = hashString(machine+'\n'+file)+'-'+hashBytes(bytes)+'.'+ext;
  const dest = dir+'/'+name;
  if (!(await exists(dest))) await writeFile(dest,bytes);
  return CACHE_DIR+'/'+name;
}

function liveSource(source,ps) {
  if (source.machine && !machines().some(m => m.name === source.machine && m.layout === 'ready')) return false;
  return ps.some(p => p.tab === source.tab && p.pane === source.pane && p.terminal === source.terminal)
    && spaces().some(s => s.id === source.space && (s.machine ?? null) === (source.machine ?? null) &&
      s.active && s.tabs.some(t => t.id === source.tab && t.active));
}

export async function handleLink(click) {
  if (click?.link?.kind !== 'file') return 'pass';
  const {link,source} = click;
  const machine = source?.machine ?? null;
  if (!machine && !link.path) return 'pass';
  const tab = source?.tab;
  const key = 'preview-request-'+tab;
  // A later click, including a code link, supersedes an unfinished image read.
  if (!machine && !IMAGE_RE.test(link.path)) {
    if (tab) localStorage.removeItem(key);
    return await openInEditor(link.path,link.line,link.column) ? 'handled' : 'pass';
  }
  if (!tab || !liveSource(source,panes())) {
    if (!machine) return 'pass';
    notify({title:'Preview unavailable · '+machine,body:'Check the connection and reopen the file link.'});
    return 'handled';
  }
  const token = Date.now().toString(36)+'-'+Math.random().toString(36);
  localStorage.setItem(key,token);
  const current = ps => localStorage.getItem(key) === token && liveSource(source,ps);
  try {
    let userHome;
    if (machine && link.raw?.startsWith('~/')) {
      const result = await exec('pwd',[],{on:machine,timeout:4000});
      if (!current(panes())) return 'handled';
      if (result.code === 0) userHome = result.stdout.replace(/\n$/,'');
    }
    const path = machine ? remotePath(link,source.cwd,userHome) : link.path;
    if (!path) throw Error('Use an absolute path or a path relative to the terminal folder.');
    if (machine && (!IMAGE_RE.test(path) || /\.svg$/i.test(path))) {
      // Keep source text in the transient viewer, never in shared or layout state.
      openOverlay({mod:'link-opener',kind:'dialog',width:0.82,height:0.8,
        props:{remoteText:true,machine,file:path,line:link.line,column:link.column}});
      return 'handled';
    }
    const cached = machine ? await cacheRemote(machine,path) : await cachePreviewImage(path);
    if (!cached) return 'pass';
    const ps = panes();
    if (!current(ps)) return 'handled';
    const slots = retainedSlots(shared('sheet.previews'),ps,machines());
    const hit = findPreview(slots,ps,tab,path,cached,machine);
    if (hit) {
      const [id,slot] = hit;
      setShared('sheet.previews',{...slots,[id]:{...slot,file:path,cached,machine,revision:token}});
      run('pane.focus',{pane:slot.pane});
    } else splitPreview(tab,source.pane,path,cached,ps,run,machine,
      (id,slot) => setShared('sheet.previews',{...slots,[id]:slot}));
    return 'handled';
  } catch (err) {
    if (!machine) return 'pass';
    if (current(panes())) notify({title:'Preview unavailable · '+machine,body:String(err.message || err),level:'warning'});
    return 'handled';
  } finally {
    if (localStorage.getItem(key) === token) localStorage.removeItem(key);
  }
}
