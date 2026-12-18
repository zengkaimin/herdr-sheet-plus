// Project icon discovery, content-hashed caching under ~/.config/herdr-app/space-icons/,
// optional space-icons.json overrides, and theme-aware tile rendering.

import { exists, mkdir, readFile, writeFile, unlink } from "fs/promises";
import { appHome, home, exec, settings, window } from "herdr";

export const ICON_CACHE_DIR = "space-icons";
export const ICON_STORAGE_KEY = "spaces.icons.v1";
export const ICON_OVERRIDES_FILE = "space-icons.json";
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

export const cleanDir = (p) => (typeof p === "string" ? p.replace(/\/+$/, "") : "");

export function fileExt(path) {
  const m = /\.([a-z0-9]+)$/i.exec(path);
  return m ? m[1].toLowerCase() : "png";
}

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
  const adaptive = /<style\b/i.test(full) || /currentColor/i.test(full);
  return { valid: true, adaptive };
}

// Normalize PNG alpha margins once per content hash. Other formats and hosts
// without ffmpeg use their original tile. Never rewrite the source favicon.
async function normalizePng(bytes, dest) {
  if (!isPng(bytes) || bytes.length < 26) return false;
  const dims = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const w=dims.getUint32(16), h=dims.getUint32(20);
  if (!w || !h || Math.max(w,h)>2048 || (w===h && ![3,4,6].includes(bytes[25]))) return false;
  const src = dest+'.source.png';
  try {
    await writeFile(src,bytes);
    const args=['-nostdin','-hide_banner','-i',src,'-frames:v','1','-vf'];
    const box = await exec('ffmpeg',[...args,'format=rgba,alphaextract,bbox=min_val=8','-f','null','-'],{timeout:2500});
    const match = box.stderr.match(/crop=(\d+):(\d+):(\d+):(\d+)/);
    if (!match) return false;
    const [bw,bh,x,y] = match.slice(1).map(Number);
    const side = Math.max(bw,bh);
    if (w===h && side >= w*0.8) return false;
    const edge = Math.ceil(side*1.12);
    const filter = 'format=rgba,crop='+[bw,bh,x,y].join(':')+',pad='+edge+':'+edge+':(ow-iw)/2:(oh-ih)/2:color=black@0,scale=96:96';
    const r = await exec('ffmpeg',[...args,filter,'-y',dest],{timeout:2500});
    return r.code === 0;
  } catch { return false; }
  finally { try {await unlink(src);} catch {} }
}

async function cacheIconBytes(bytes, ext) {
  const baseDir = cleanDir(appHome());
  const cacheDir = `${baseDir}/${ICON_CACHE_DIR}`;
  await mkdir(cacheDir, { recursive: true });
  const rel = `${ICON_CACHE_DIR}/${hashBytes(bytes)}${ext === "png" ? "-tile" : ""}.${ext}`;
  const abs = `${baseDir}/${rel}`;
  if (!(await exists(abs)) && !(ext === "png" && await normalizePng(bytes,abs))) await writeFile(abs, bytes);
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

export async function cacheIconFromFile(abs, ext) {
  const userHome = cleanDir(home());
  if (abs.startsWith(`${userHome}/`)) {
    try {
      if (!(await exists(abs))) return null;
      const bytes = await readFile(abs);
      if (!bytes.length || bytes.length > MAX_ICON_BYTES) return null;
      if (ext === "svg") return inspectSvg(bytes).valid ? await cacheIconBytes(bytes, "svg") : null;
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
  if (ext === "svg") return null;
  return await convertWithSips(abs, hashString(`${abs}:${Date.now()}`));
}

export async function resolveIconSpec(spec) {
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

export async function findIconInDir(dir) {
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

export const emptyOverrides = () => ({ bySpace: {}, byName: {}, byFolder: {} });

export async function readOverridesRaw() {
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

export async function writeOverridesRaw(doc) {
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

export async function loadIconOverrides() {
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
