// 4-layer local dev server port detector:
// 1. Only processes whose live cwd falls inside an open local Space (or its git root).
// 2. Excludes macOS ephemeral ports (>= 49152) and AI agent / IDE / LSP / MCP processes.
// 3. Deduplicates IPv4/IPv6 listeners on the same (space, port) and infers framework name.
// 4. Stops processes gracefully via SIGTERM on verified PIDs only.

import { exec, window } from "herdr";

const MIN_PORT = 1024;
const MAX_PORT = 49151;

const EXCLUDE_CMD = /(?:^|\/|\s)(?:agy|codex|claude|pi|droid|opencode|cursor|zed|herdr|herdr-app|herdr-core|tsserver|eslint_d|prettierd|raycast)(?:\s|$)|language[-_]?server|mcp[-_]?server|\bRaycast\b/i;

const FRAMEWORKS = [
  [/next-server|\bnext\s+(?:dev|start)\b/i, "Next.js"],
  [/\bvite\b/i, "Vite"],
  [/\bwrangler\b|\bworkerd\b/i, "Wrangler"],
  [/\bastro\b/i, "Astro"],
  [/\bnuxt\b|\bnitro\b/i, "Nuxt"],
  [/\bremix\b|\breact-router\b/i, "Router"],
  [/\bwebpack\b/i, "Webpack"],
  [/\buvicorn\b|\bgunicorn\b|\bfastapi\b/i, "Uvicorn"],
  [/\bflask\b|\bdjango\b|manage\.py/i, "Python"],
  [/http\.server/i, "Python"],
  [/\bhugo\b/i, "Hugo"],
  [/\bbun\b/i, "Bun"],
  [/\bdeno\b/i, "Deno"],
  [/\bcargo\b/i, "Rust"],
  [/\brails\b|\bpuma\b/i, "Rails"],
  [/\bphp\b/i, "PHP"],
  [/\bgo\s+run\b/i, "Go"],
  [/\bnode\b/i, "Node"],
];

function cleanDir(p) {
  return typeof p === "string" ? p.replace(/\/+$/, "") : "";
}

function inferFramework(fullCmd, shortCmd) {
  for (const [rx, label] of FRAMEWORKS) {
    if (rx.test(fullCmd)) return label;
  }
  const base = (shortCmd || fullCmd || "server").trim().split(/\s+/)[0].split("/").pop();
  return base ? base.slice(0, 14) : "Server";
}

function matchSpace(cwd, spaceRoots) {
  const norm = cleanDir(cwd);
  if (!norm) return null;
  let best = null;
  for (const root of spaceRoots) {
    if (norm === root.dir || norm.startsWith(`${root.dir}/`)) {
      if (!best || root.dir.length > best.dir.length) best = root;
    }
  }
  return best;
}

// `spaceRoots`: [{ spaceId, spaceName, dir }] for local spaces (normalized dirs, deduplicated).
export async function scanDevPorts(spaceRoots) {
  if (!spaceRoots.length || window()?.platform === "windows") return [];
  let lsofOut = "";
  try {
    const r = await exec("lsof", ["-iTCP", "-sTCP:LISTEN", "-P", "-n"], { timeout: 4000 });
    lsofOut = r.stdout || "";
  } catch {
    return [];
  }

  // Parse candidate listeners in non-ephemeral user port range.
  const byPid = new Map();
  for (const line of lsofOut.split(/\r?\n/).slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 9) continue;
    const shortCmd = parts[0];
    const pid = Number(parts[1]);
    if (!Number.isInteger(pid) || pid <= 1) continue;
    const name = parts[8];
    const colon = name.lastIndexOf(":");
    if (colon < 0) continue;
    const port = Number(name.slice(colon + 1));
    if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) continue;
    let entry = byPid.get(pid);
    if (!entry) {
      entry = { pid, shortCmd, ports: new Set() };
      byPid.set(pid, entry);
    }
    entry.ports.add(port);
  }

  if (!byPid.size) return [];
  const pidCsv = [...byPid.keys()].join(",");

  // Fetch exact cwd and full command line in parallel.
  const [cwdRes, psRes] = await Promise.all([
    exec("lsof", ["-a", "-p", pidCsv, "-d", "cwd", "-Fn"], { timeout: 4000 }).catch(() => ({ stdout: "" })),
    exec("ps", ["-p", pidCsv, "-o", "pid=,command="], { timeout: 4000 }).catch(() => ({ stdout: "" })),
  ]);

  let curPid = null;
  for (const line of (cwdRes.stdout || "").split(/\r?\n/)) {
    if (line.startsWith("p")) curPid = Number(line.slice(1));
    else if (line.startsWith("n") && curPid && byPid.has(curPid)) {
      byPid.get(curPid).cwd = line.slice(1);
    }
  }

  for (const line of (psRes.stdout || "").split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    if (byPid.has(pid)) byPid.get(pid).fullCmd = m[2].trim();
  }

  // Filter and deduplicate by (spaceId, port).
  const dedup = new Map();
  for (const entry of byPid.values()) {
    const owner = matchSpace(entry.cwd, spaceRoots);
    if (!owner) continue;
    const fullCmd = entry.fullCmd || entry.shortCmd;
    if (EXCLUDE_CMD.test(fullCmd) || EXCLUDE_CMD.test(entry.shortCmd)) continue;
    const framework = inferFramework(fullCmd, entry.shortCmd);

    for (const port of entry.ports) {
      const key = `${owner.spaceId}:${port}`;
      const existing = dedup.get(key);
      if (existing) {
        if (!existing.pids.includes(entry.pid)) existing.pids.push(entry.pid);
      } else {
        dedup.set(key, {
          key,
          port,
          pids: [entry.pid],
          spaceId: owner.spaceId,
          spaceName: owner.spaceName,
          framework,
          command: fullCmd,
          url: `http://127.0.0.1:${port}`,
        });
      }
    }
  }

  return [...dedup.values()].sort((a, b) => a.port - b.port || a.spaceName.localeCompare(b.spaceName));
}

export async function openPortInBrowser(url) {
  const cmd = window()?.platform === "linux" ? "xdg-open" : "open";
  try {
    await exec(cmd, [url], { timeout: 5000 });
  } catch {}
}

export async function stopPortPids(pids) {
  const valid = (pids || []).filter(p => Number.isInteger(p) && p > 1).map(String);
  if (!valid.length) return false;
  try {
    const r = await exec("kill", ["-TERM", ...valid], { timeout: 4000 });
    return r.code === 0;
  } catch {
    return false;
  }
}
