// A reachable core may still be loading its layout. Structural actions need both.
export function machineState(name, slots, info) {
  const layout = slots.find(slot => slot.name === name)?.layout;
  if (layout === 'ready') return 'ready';
  if (layout === 'loading') return 'loading';
  if (info?.state === 'needs_login') return 'login';
  if (layout === 'unavailable') return 'offline';
  if (!name) return 'ready';
  return !info || info.state === 'connected' ? 'loading' : 'offline';
}

export const stateName = { ready: 'Connected', loading: 'Loading…', login: 'Login needed', offline: 'Offline' };

export function machineTarget(name, spaces, panes, history, last) {
  const mine = spaces.filter(s => (s.machine ?? null) === name);
  const active = mine.find(s => s.active);
  if (active) return { space:active };
  const tabs = new Map(mine.flatMap(s => s.tabs.map(t => [t.id,s])));
  const byId = new Map(panes.map(p => [p.pane,p.tab]));
  const saved = last?.[JSON.stringify(name)];
  if (saved && tabs.get(saved.tab)?.id === saved.space && byId.get(saved.pane) === saved.tab)
    return {space:tabs.get(saved.tab),pane:saved.pane};
  for (const pane of history ?? []) {
    const space = tabs.get(byId.get(pane));
    if (space) return { space, pane };
  }
  return { space:mine[0] };
}

export function agentsByMachine(spaces, agents) {
  const owners = new Map(spaces.map(s => [s.id,s.machine ?? null]));
  const groups = new Map();
  for (const a of agents) {
    if (!owners.has(a.space) || !a.pane || a.status === 'idle') continue;
    const name = owners.get(a.space);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(a);
  }
  return groups;
}
