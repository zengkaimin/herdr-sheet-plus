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
  const candidates = spaces.filter(s => repo.spaceIds.includes(s.id));
  const current = candidates.find(s => s.active);
  if (current) return current;
  const byPane = new Map(panes.map(p => [p.pane, p.tab]));
  for (const id of history ?? []) {
    const match = candidates.find(s => s.tabs.some(t => t.id === byPane.get(id)));
    if (match) return match;
  }
  return candidates[0];
}
