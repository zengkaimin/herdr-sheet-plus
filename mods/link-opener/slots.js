export function liveSlots(slots, panes) {
  const live = new Map(panes.filter(p => p.mod === 'link-opener').map(p => [p.pane,p.tab]));
  return Object.fromEntries(Object.entries(slots ?? {}).filter(([,s]) => live.has(s.pane)).map(([k,s])=>[k,{...s,tab:live.get(s.pane)}]));
}

export function findPreview(slots, panes, tab, file) {
  const local = Object.entries(liveSlots(slots,panes)).filter(([,s]) => s.tab === tab);
  return local.find(([,s]) => s.file === file) ?? local.find(([,s]) => !s.keep);
}

export function identifyPreview(props, slots, panes) {
  const known = slots?.[props.slot]?.pane ?? props.pane;
  const candidates = panes.filter(p => p.mod === 'link-opener' &&
    (known ? p.pane === known : p.tab === props.tab && !props.before?.includes(p.pane)));
  return candidates.length === 1 ? candidates[0].pane : null;
}

export function splitPreview(tab, pane, file, cached, panes, run) {
  const slot = Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const before = panes.filter(p => p.tab === tab && p.mod === 'link-opener').map(p=>p.pane);
  run('pane.split', {direction:'right', ...(pane ? {pane} : {}), mod:'link-opener',props:{tab, slot, before, file, cached}});
}
