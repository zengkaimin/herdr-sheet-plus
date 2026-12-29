// Keep the repository identity distinct from the place to return to.
export function mergeSpaces(results) {
  const repos = new Map();
  for (const r of results.filter(Boolean)) {
    const prev = repos.get(r.key);
    if (!prev) repos.set(r.key, {...r, spaceIds:[r.spaceId]});
    else if (!prev.spaceIds.includes(r.spaceId)) prev.spaceIds.push(r.spaceId);
  }
  return [...repos.values()];
}

export function resolveSpace(repo, spaces, panes, history) {
  const candidates = spaces.filter(s => (s.machine ?? null) === (repo.machine ?? null) && repo.spaceIds.includes(s.id));
  const current = candidates.find(s => s.active);
  if (current) return current;
  const byPane = new Map(panes.map(p => [p.pane, p.tab]));
  for (const id of history ?? []) {
    const match = candidates.find(s => s.tabs.some(t => t.id === byPane.get(id)));
    if (match) return match;
  }
  return candidates[0];
}

export function repoOrder(a,b) {
  const score = x => (x.dirty ? 4 : 0) + (x.ahead > 0 ? 2 : 0) + (x.behind > 0 ? 1 : 0);
  return score(b) - score(a) || b.files.length - a.files.length || b.ahead - a.ahead
    || a.spaceName.localeCompare(b.spaceName) || (a.machine || '').localeCompare(b.machine || '');
}

// Reserve work for different machines instead of filling every slot with one slow host.
export async function scanGroups(groups, visit, finish, current) {
  const queue = Array.from(groups.entries()).sort(([a],[b])=>Number(!!a)-Number(!!b));
  if (!queue.length) return;
  const hosts = Math.min(3, queue.length);
  const workers = Math.floor(6 / hosts);
  await Promise.all(Array.from({length:hosts},async () => {
    while (queue.length && current()) {
      const [machine,targets] = queue.shift();
      let next = 0;
      await Promise.all(Array.from({length:Math.min(workers,targets.length)},async () => {
        while (next < targets.length && current()) await visit(targets[next++]);
      }));
      if (current()) await finish(machine);
    }
  }));
}

// A linked worktree may be nested under its main checkout.
export function checkoutRoot(items,machine,cwd) {
  let top = null;
  for (const item of items) {
    if (item.machine !== machine || !item.top || (top && item.top.length <= top.length)) continue;
    if (cwd === item.top || cwd?.startsWith(item.top+'/')) top = item.top;
  }
  return top;
}

export function belongsToTask(scope,folder,port) {
  return !!folder && scope.machine === port.machine && (folder === port.cwd || folder === port.taskFolder);
}

export async function serviceRoot(machine,cwd,exec) {
  try {
    const r = await exec('git',['rev-parse','--path-format=absolute','--show-toplevel'],{cwd,on:machine,timeout:4000});
    if (r.code === 0 && r.stdout.startsWith('/')) return r.stdout.replace(/\n$/,'');
  } catch {} // Without a verified Git root only an exact folder match is safe.
  return null;
}

// A path prefix is only a candidate, never proof of ownership.
export async function verifyServices(rows,scope,exec,current = () => true) {
  const roots = new Map();
  const root = async (machine,cwd) => {
    const key = JSON.stringify([machine,cwd]);
    if (roots.has(key)) return roots.get(key);
    if (!current()) return null;
    const top = await serviceRoot(machine,cwd,exec);
    roots.set(key,top);
    return top;
  };
  const result = [];
  for (const row of rows) {
    if (!current()) break;
    const {machine,cwd,ownerDir,projectRoot} = row;
    if (ownerDir && ownerDir !== cwd && (!projectRoot ||
        await root(machine,cwd) !== projectRoot || await root(machine,ownerDir) !== projectRoot)) continue;
    let taskFolder = null;
    if (scope?.folder && scope.machine === machine && scope.folder !== cwd) {
      const top = await root(machine,scope.folder);
      if (top && top === await root(machine,cwd)) taskFolder = scope.folder;
    }
    result.push({...row,taskFolder});
  }
  return result;
}
