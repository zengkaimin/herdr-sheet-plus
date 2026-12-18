const URGENCY = { blocked: 4, done: 3, working: 2, idle: 1 };
// Keep pinned groups first, float space groups with active agents (blocked > done > working)
// above purely idle groups, AND sort members inside each space group by urgency so active
// agents always appear first under their project.
export function orderSpaceGroups(groups) {
  const memberRank = ({ state, agent }) => Math.max(URGENCY[state] ?? 0, URGENCY[agent.status] ?? 0);
  const prepared = groups.map((g, idx) => {
    const members = g.id === "pinned"
      ? g.members
      : g.members
          .map((m, mi) => ({ m, mi, r: memberRank(m) }))
          .sort((a, b) => b.r - a.r || a.mi - b.mi)
          .map(x => x.m);
    const rank = g.id === "pinned"
      ? 10
      : members.reduce((top, m) => Math.max(top, memberRank(m)), 1);
    return { g: { ...g, members, active: rank > 1 }, idx, rank };
  });
  return prepared
    .sort((a, b) => (b.rank > 1 || a.rank > 1 ? b.rank - a.rank : 0) || a.idx - b.idx)
    .map(x => x.g);
}

// Keep a single active task directly clickable. Show a project heading only
// when it groups several live rows. Idle siblings share the history section.
export function sessionSections(groups, keep, byPriority, activeOnly) {
  const sections = [], history = [];
  for (const group of groups) {
    const {members, spaceId} = group;
    if (byPriority || !spaceId) {
      sections.push({...group,blocks:[{members}]});
      continue;
    }
    const live = [], idle = [];
    for (const item of members) {
      if (item.state === 'idle' && !keep(item.agent)) idle.push(item);
      else live.push(item);
    }
    if (live.length) {
      const single = live.length === 1;
      sections.push({...group, members:live, header:!single,
        blocks:[{members:live,kind:single ? 'single' : 'group'}]});
    }
    if (idle.length && !activeOnly) {
      history.push({members:idle,spaceId,label:group.label,kind:idle.length > 1 ? 'project' : 'single'});
    }
  }
  if (history.length) sections.push({
    id:'status-idle',state:'idle',label:'Other sessions',blocks:history,
    members:history.flatMap(block => block.members),
  });
  return sections;
}

export function blockKey(block) {
  return block.kind === 'project' ? 'project-'+block.spaceId : null;
}

export function sectionOpen(group, idleOpen, folded) {
  if (group.state === 'idle') return idleOpen;
  return group.header === false || !folded.has(group.id);
}

export function navigationOrder(groups, idleOpen, folded, expanded) {
  const visible = [], hidden = [];
  for (const group of groups) {
    const open = sectionOpen(group, idleOpen, folded);
    for (const block of group.blocks) {
      const key = blockKey(block);
      const rows = open && (!key || expanded.has(key)) ? visible : hidden;
      for (const {agent} of block.members) rows.push(agent.address);
    }
  }
  return visible.concat(hidden);
}
