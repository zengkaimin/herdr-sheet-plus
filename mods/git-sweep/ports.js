// Development servers on this computer and connected Unix machines:
// 1. Only processes whose live cwd falls inside an open Space (or its git root).
// 2. Excludes macOS ephemeral ports (>= 49152) and AI agent / IDE / LSP / MCP processes.
// 3. Deduplicates IPv4/IPv6 listeners on the same (space, port) and infers framework name.
// 4. Stops processes gracefully via SIGTERM on verified PIDs only.

import { exec, hc, window, notify } from "herdr";

// A Herdr alias is not a DNS name. Only use explicit Ponte targets or the
// established Mac mini mapping. Never treat a remote loopback as our own.
export async function localPonteHost(execute = exec) {
  if (window()?.platform !== 'macos') return null;
  try {
    const r = await execute('hostname',['-s'],{timeout:2000});
    if (r.code === 0 && /(?:^|de)mac-?mini$/i.test(r.stdout.trim())) return 'macmini.sgponte';
  } catch {}
  return null;
}

export async function ponteHost(machine, list = hc) {
  try {
    const r = await list(['machine','ls','--json']);
    if (r.code !== 0) return null;
    const m = JSON.parse(r.stdout).machines?.find(x => x.name === machine && x.state === 'connected' && !x.temporary);
    if (!m || m.via) return null;
    const host = (m.target || '').split('@').pop().toLowerCase();
    if (host === 'macmini') return 'macmini.sgponte';
    if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sgponte$/.test(host)) return host;
  } catch {}
  return null;
}

// User-initiated HEAD only. Report the actual HTTP status (including auth
// challenges and redirects), with no cookies, redirect follow or curl config.
export async function checkAddress(url, execute = exec) {
  if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.sgponte):\d+$/.test(url)) return 'Unavailable';
  try {
    const r = await execute('curl',['-q','-sI','--noproxy','*','--max-time','4','-o','/dev/null','-w','%{http_code}',url],{timeout:5000});
    if (r.code === 0 && /^[1-5]\d\d$/.test(r.stdout)) return 'HTTP '+r.stdout;
  } catch {}
  return 'No response';
}

const MIN_PORT = 1024;
const MAX_PORT = 49151;

const EXCLUDE_CMD = /(?:^|\/|\s)(?:agy|codex|claude|pi|droid|opencode|cursor|zed|herdr|herdr-app|herdr-core|tsserver|eslint_d|prettierd|raycast)(?:\s|$)|language[-_]?server|mcp[-_]?server|\bRaycast\b/i;

// Match the executable and its entry point, never arbitrary arguments.
function serverKind(cmd) {
  const [exe, ...args] = cmd.split(/\s+/);
  const name = exe.split('/').pop();
  if (/^python(?:\d+(?:\.\d+)?)?$/i.test(name) && args[0]==='-m' && args[1]==='http.server') return 'Python';
  if (name==='php' && args[0]==='-S') return 'PHP';
  if (name==='hugo' && args[0]==='server') return 'Hugo';
  const entry = /^(?:node|bun|nodejs)$/.test(name) ? (args.shift() || '').split('/').pop() : name;
  if (/^vite(?:\.js)?$/.test(entry)) return 'Vite';
  if (entry==='next-server' || (entry==='next' && /^(?:dev|start)$/.test(args[0]))) return 'Next.js';
  if (/^wrangler(?:\.js)?$/.test(entry) && (args[0]==='dev' || (args[0]==='pages' && args[1]==='dev'))) return 'Wrangler';
  if (name==='workerd') return 'Wrangler';
  if (entry==='astro' && /^(?:dev|preview)$/.test(args[0])) return 'Astro';
  if (entry==='nuxt' && args[0]==='dev') return 'Nuxt';
  if (entry==='webpack-dev-server') return 'Webpack';
  if (name==='uvicorn' || name==='gunicorn') return 'Uvicorn';
  return null;
}

function cleanDir(p) {
  return typeof p === "string" ? p.replace(/\/+$/, "") : "";
}

function matchSpace(cwd, spaceRoots) {
  const norm = cleanDir(cwd);
  if (!norm) return null;
  let best = null;
  for (const root of spaceRoots) {
    if (norm === root.dir || (root.checkout && norm.startsWith(`${root.dir}/`))) {
      if (!best || root.dir.length > best.dir.length) best = root;
    }
  }
  return best;
}

export async function scanDevPorts(spaceRoots, execute = exec, machine = null, ponte = null) {
  if (!spaceRoots.length || (!machine && window()?.platform === "windows")) return [];
  const options = {timeout:machine ? 8000 : 4000,on:machine};
  const r = await execute('lsof', ['-iTCP','-sTCP:LISTEN','-P','-n'], options);
  if (r.stderr?.trim() || (r.code !== 0 && r.code !== 1)) throw Error('Cannot verify listeners');
  const lsofOut = r.stdout || '';

  // Parse candidate listeners in non-ephemeral user port range.
  const byPid = new Map(), owners = new Map();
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
    if (!Number.isInteger(port)) continue;
    if (!owners.has(port)) owners.set(port,new Set());
    owners.get(port).add(pid);
    let entry = byPid.get(pid);
    if (!entry) {
      entry = { pid, shortCmd, ports: new Map() };
      byPid.set(pid, entry);
    }
    const hosts = entry.ports.get(port) ?? new Set();
    hosts.add(name.slice(0,colon));
    entry.ports.set(port, hosts);
  }

  if (!byPid.size) return [];
  const pidCsv = [...byPid.keys()].join(",");

  const cwdRes = await execute('lsof', ['-a','-p',pidCsv,'-d','cwd','-Fn'], options);
  if (!cwdRes.stdout) throw Error('Process folders unavailable');

  let curPid = null;
  for (const line of (cwdRes.stdout || "").split(/\r?\n/)) {
    if (line.startsWith("p")) curPid = Number(line.slice(1));
    else if (line.startsWith("n") && curPid && byPid.has(curPid)) {
      byPid.get(curPid).cwd = line.slice(1);
    }
  }

  // Only inspect command lines after matching a project directory.
  const owned = [...byPid.values()].filter(p => matchSpace(p.cwd,spaceRoots));
  if (!owned.length) return [];
  const psRes = await execute('ps', ['-ww','-p',owned.map(p => p.pid).join(','),'-o','pid=,lstart=,command='], options);
  if (!psRes.stdout) throw Error('Process identity unavailable');
  for (const line of psRes.stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    if (byPid.has(pid)) Object.assign(byPid.get(pid), {start:m[2], fullCmd:m[3].trim()});
  }

  // Filter and deduplicate by (spaceId, port).
  const dedup = new Map();
  for (const entry of byPid.values()) {
    const owner = matchSpace(entry.cwd, spaceRoots);
    if (!owner) continue;
    if (!entry.fullCmd || !entry.start) continue;
    const fullCmd = entry.fullCmd;
    if (EXCLUDE_CMD.test(fullCmd) || EXCLUDE_CMD.test(entry.shortCmd)) continue;
    const framework = serverKind(fullCmd);
    if (!framework) continue;
    for (const [port, hosts] of entry.ports) {
      if (port < MIN_PORT || port > MAX_PORT) continue;
      const host = hosts.has('*') || hosts.has('0.0.0.0') || hosts.has('[::]') ? '*' : hosts.has('127.0.0.1') ? '127.0.0.1' : hosts.has('[::1]') ? '[::1]' : null;
      if (!host) continue;
      const identity = machine ? null : JSON.stringify([entry.pid,entry.start,entry.cwd,fullCmd,[...hosts].sort(),[...entry.ports.keys()].sort()]);
      const key = JSON.stringify([machine,owner.spaceId,port]);
      const existing = dedup.get(key);
      if (existing) {
        existing.pids.push(entry.pid);
        existing.identities.push(identity);
        existing.canStop = false;
      } else {
        dedup.set(key, {
          key, machine, cwd:entry.cwd, wildcard:host === '*',
          ownerDir:owner.anchor ?? owner.dir, projectRoot:owner.checkout ? owner.dir : null,
          port,
          pids: [entry.pid], identities:[identity],
          canStop:!machine && entry.ports.size === 1 && owners.get(port).size === 1 && !/^(?:\S+\/)?workerd\b/.test(fullCmd),
          ponte:host === '*' && ponte ? 'http://'+ponte+':' + port : null,
          spaceId: owner.spaceId,
          spaceName: owner.spaceName,
          framework,
          url: 'http://' + (host === '*' ? '127.0.0.1' : host) + ':' + port,
        });
      }
    }
  }

  return [...dedup.values()].sort((a, b) => a.port - b.port || a.spaceName.localeCompare(b.spaceName));
}

export async function openPortInBrowser(url) {
  const cmd = window()?.platform === "linux" ? "xdg-open" : "open";
  try {
    const result = await exec(cmd, [url], {timeout:5000});
    if (result.code) throw Error();
  } catch { notify({title:'Cannot open ' + url,level:'error'}); }
}

export async function portsReleased(rows, execute = exec) {
  if (rows.some(r => r.machine)) return false;
  // Check *all* listeners here. A restarted or unrelated service can take the port.
  const result = await execute('lsof', ['-nP','-iTCP:'+rows.map(r=>r.port).join(','),'-sTCP:LISTEN','-Fp'], {timeout:4000});
  return result.code === 1 && !result.stdout.trim() && !result.stderr.trim();
}

export async function stopVerified(selected, scan, execute = exec) {
  if (!selected.length) throw Error('No servers selected');
  if (selected.some(r => r.machine)) throw Error('Remote services are read-only');
  const current = await scan();
  const pids = selected.map(old => {
    const live = current.find(x => x.key === old.key);
    if (live?.machine || !live?.canStop || !old.canStop || !old.identities[0] || live.identities[0] !== old.identities[0]
        || live.pids.length !== 1 || !Number.isInteger(live.pids[0]) || live.pids[0] <= 1)
      throw Error('Listener changed or shared. Refresh before stopping.');
    return live.pids[0];
  });
  const r = await execute('kill', ['-TERM', ...new Set(pids.map(String))], {timeout:4000});
  if (r.code !== 0) throw Error('Could not stop all selected processes');
}
