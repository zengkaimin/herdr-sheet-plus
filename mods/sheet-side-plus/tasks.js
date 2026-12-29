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
  const terminalId = space?.machine && pane?.terminal?.startsWith(space.machine+'/')
    ? pane.terminal.slice(space.machine.length+1) : pane?.terminal;
  const suffix = tab?.panes > 1 && terminalId ? terminalId : index;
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

// Removing the active machine can leave every space inactive even though
// Herdr is displaying a live tab on this computer. Only repair the view.
export function withFocusedSpace(spaces, focus) {
  if (!focus?.space || !focus.tab || spaces.some(s => s.active)) return spaces;
  const current = spaces.find(s => s.id === focus.space && s.tabs?.some(t => t.id === focus.tab && t.active));
  return current ? spaces.map(s => s === current ? {...s,active:true} : s) : spaces;
}

// Herdr can retain a disconnected machine's last panes and agent reports.
// Keep that snapshot out of live counts, search and task navigation.
export function connectedSpaces(spaces,slots) {
  const ready = new Set(slots.filter(m => m.layout === 'ready').map(m => m.name));
  return spaces.filter(s => !s.machine || ready.has(s.machine));
}

export function connectedAgents(agents,spaces) {
  const ids = new Set(spaces.map(s => s.id));
  return agents.filter(a => ids.has(a.space));
}

// A helper can be on another machine and have no pane of its own.
export function connectedTerminals(terminals,slots) {
  const ready = new Set(slots.filter(m => m.layout === 'ready').map(m => m.name));
  return terminals.filter(k => {
    const slash = k.address?.indexOf('/');
    return !(slash > 0) || ready.has(k.address.slice(0,slash));
  });
}

export function remember(history, current, live) {
  return [...new Set([current, ...(history || [])])].filter(id => id && live.has(id)).slice(0,64);
}

// Keep the meaningful end of long branch names and machine aliases visible.
export function compactLabel(text, limit = 18) {
  const chars = Array.from(text || '');
  if (chars.length <= limit) return text;
  const head = Math.floor(limit / 2);
  return chars.slice(0,head).join('') + '…' + chars.slice(head + 1 - limit).join('');
}

export function matches(query, fields, machine) {
  const haystack = fields.filter(Boolean).join(' ').toLowerCase();
  const host = (machine || 'local').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(word =>
    word.startsWith('@') && word.length > 1 ? host.includes(word.slice(1)) : haystack.includes(word));
}
