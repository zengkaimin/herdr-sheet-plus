// This module is also the task model for Tabs and Picker. No terminal history reads.
const cli = /^(?:agy|antigravity|claude|codex|pi|droid|opencode|gemini|grok|hermes|kiro-cli|qodercli|goose|amp|crush|omp|pig)\s+--?[a-z0-9]/i;
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function taskTitle(raw, space, program = {}) {
  let name = (raw ?? '').trim().replace(/^[!?@✗↻]\s*\|\s*(?=π)/u, '').replace(/^(?:\[ [!.] \]|[●○⏳✋◌|·•✓✔⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏\s\uFE0F])+/u, '');
  if (/^(?:[~/]|[A-Za-z]:\\|\S+@\S+:|t\d+$)/.test(name) || cli.test(name)) return '';
  const parts = [program?.name, program?.key, space];
  if (program?.key === 'pi') parts.push('π');
  if (program?.key === 'antigravity') parts.push('agy');
  for (const part of parts.filter(Boolean)) {
    const token = escape(part);
    name = name.replace(new RegExp('^' + token + '(?:\\s*[|:·–—]\\s*|\\s+-\\s+|$)', 'i'), '')
      .replace(new RegExp('(?:\\s*[|:·–—]\\s*|\\s+-\\s+)' + token + '$', 'i'), '').trim();
  }
  return name === space || cli.test(name) ? '' : name;
}

export function taskLabel(space, tab, pane, agent, terminal) {
  const program = agent?.program ?? pane?.program;
  const explicit = agent?.pane_name || pane?.name || (tab?.named && tab.name !== program?.name && tab.name);
  if (explicit) return explicit;
  if (agent || program?.agent) {
    // An unnamed Pi session reports its cwd. Never let this mask a real task
    // label, including when the Space itself has a different display name.
    const dir = pane?.cwd?.split('/').filter(Boolean).pop();
    for (const title of [agent?.title, pane?.title, terminal?.title]) {
      if (!title || title === pane?.terminal) continue;
      const live = taskTitle(title, space?.name, program);
      if (live && live !== dir && live !== 'π') return live;
    }
  }
  for (const raw of [terminal?.labels?.task, terminal?.name]) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim().split(/[\r\n]/)[0].slice(0,100);
    if (value && value !== program?.name && value !== space?.name) return value;
  }
  if (pane?.mod === 'link-opener') return 'Image preview';
  const base = program?.name || pane?.title || 'Terminal';
  const index = tab?.index ?? tab?.name;
  const ref = pane?.branch || (program?.agent && space?.branch);
  const branch = ref && !['main','master','HEAD','(detached)'].includes(ref) ? ref : '';
  const suffix = tab?.panes > 1 && pane?.terminal ? pane.terminal : index;
  return [branch || base, suffix].filter(Boolean).join(' · ');
}

// Only show a meaningful distinction. Space IDs remain the navigation keys.
export function spaceHints(spaces) {
  const groups = new Map(), hints = new Map();
  for (const space of spaces) {
    if (!groups.has(space.name)) groups.set(space.name, []);
    groups.get(space.name).push(space);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const labels = group.map(s => {
      const named = (s.tabs ?? []).filter(tab => tab.named && tab.name);
      return named.length === 1 && !/^#?\d+$/.test(named[0].name) ? named[0].name : '';
    });
    const branches = group.map(s => s.branch);
    const unique = [labels, branches].find(values => values.every(Boolean) && new Set(values).size === group.length);
    if (unique) group.forEach((s,i) => hints.set(s.id, unique[i]));
  }
  return hints;
}

export function nextAgent(list, status, current) {
  const pos = list.findIndex(a => a.address === current);
  return [...list.slice(pos+1), ...list.slice(0,pos+1)].find(a => a.status === status && a.address !== current);
}

export function remember(history, current, live) {
  return [...new Set([current, ...(history || [])])].filter(id => id && live.has(id)).slice(0,64);
}

export function matches(query, fields) {
  const haystack = fields.filter(Boolean).join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(word => haystack.includes(word));
}
