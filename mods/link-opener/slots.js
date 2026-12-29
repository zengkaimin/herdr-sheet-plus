export function liveSlots(slots, panes) {
  const live = new Map(panes.filter(p => p.mod === 'link-opener').map(p => [p.pane,p.tab]));
  return Object.fromEntries(Object.entries(slots ?? {}).filter(([,s]) => live.has(s.pane)).map(([k,s])=>[k,{...s,tab:live.get(s.pane)}]));
}

// A disconnected core temporarily drops its panes from panes(). Keep those
// registrations (and their pinned snapshots) but never offer them for reuse.
export function retainedSlots(slots, panes, machines, now = Date.now()) {
  const saved = liveSlots(slots,panes);
  const away = new Set(machines.filter(m => m.name && m.layout !== 'ready').map(m => m.name));
  for (const [key,s] of Object.entries(slots ?? {})) {
    if (s.pane ? away.has(s.machine) : now - s.requested < 30000) saved[key] = s;
  }
  return saved;
}

export function findPreview(slots, panes, tab, file, cached, machine = null) {
  const local = Object.entries(liveSlots(slots,panes)).filter(([,s]) => s.tab === tab && (s.machine ?? null) === machine);
  // A kept image is a snapshot. Regenerating the same path must not overwrite it.
  return local.find(([,s]) => s.file === file && s.cached === cached)
    ?? local.find(([,s]) => s.file === file && !s.keep)
    ?? local.find(([,s]) => !s.keep);
}

export function identifyPreview(props, slots, panes) {
  const slot = slots?.[props.slot];
  if (!slot) return null;
  const candidates = panes.filter(p => p.mod === 'link-opener' &&
    (slot.pane ? p.pane === slot.pane : p.tab === slot.tab && !slot.before.includes(p.pane)));
  return candidates.length === 1 ? candidates[0].pane : null;
}

// Pane props travel with the core's layout, verbatim. Only the opaque slot
// belongs there. File paths, cache names and pane IDs belong to this screen.
export function splitPreview(tab, pane, file, cached, panes, run, machine, register) {
  const slot = Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const before = panes.filter(p => p.tab === tab && p.mod === 'link-opener').map(p=>p.pane);
  register(slot,{tab,before,file,cached,machine,requested:Date.now()});
  run('pane.split',{direction:'right',pane,mod:'link-opener',props:{slot}});
}
