// NUL framing and --no-renames keep filenames identical to Herdr Changes.
export const statusArgs = ['--no-optional-locks','-c','core.fsmonitor=false','status','--porcelain=v1','-b','-z','--no-renames','--untracked-files=all'];

export function parsePorcelain(stdout) {
  const [header, ...entries] = stdout.split('\0');
  if (!header.startsWith('## ') || !stdout.endsWith('\0')) throw Error('Incomplete Git status');
  const [head, upstream] = header.slice(3).split('...');
  const detached = head === 'HEAD (no branch)' || head.startsWith('HEAD (');
  const branch = detached ? '(detached)' : head.replace(/^No commits yet on /, '');
  const ahead = Number(upstream?.match(/ahead (\d+)/)?.[1] ?? 0);
  const behind = Number(upstream?.match(/behind (\d+)/)?.[1] ?? 0);
  const sync = detached ? 'Detached' : !upstream ? 'No upstream' : upstream.endsWith(' [gone]') ? 'Upstream gone' : '';
  const files = entries.filter(Boolean).map(entry => {
    const xy = entry.slice(0,2), path = entry.slice(3);
    const code = /U|AA|DD/.test(xy) ? 'U' : xy === '??' ? '?' : xy.includes('D') ? 'D' : xy.includes('A') ? 'A' : 'M';
    return {code, path, xy, untracked:xy === '??'};
  });
  const untracked = files.filter(f => f.untracked).length;
  const dirty = files.length > 0;
  return {branch, ahead, behind, sync, files, dirty, modified:files.length-untracked, untracked,
    needsAttention:dirty || !!sync || ahead>0 || behind>0};
}

export async function fileDiff(item, file, exec) {
  const git = args => exec('git', ['--no-optional-locks','--literal-pathspecs','-c','core.fsmonitor=false', ...args], {cwd:item.top,on:item.machine});
  const options = ['diff','--no-ext-diff','--no-textconv','--no-color','--no-renames'];
  const args = file.untracked ? [['--no-index','--','/dev/null',file.path]] : [];
  if (!file.untracked) {
    if (file.xy[0] !== ' ') args.push(['--cached','--',file.path]);
    if (file.xy[1] !== ' ') args.push(['--',file.path]);
  }
  const output = [];
  for (const target of args) {
    const r = await git([...options,...target]);
    if (r.code !== 0 && !(file.untracked && r.code === 1)) throw Error(r.stderr || 'Cannot read diff');
    if (r.stdout) output.push((file.untracked ? 'New file' : target[0] === '--cached' ? 'Staged' : 'Unstaged') + '\n' + r.stdout);
  }
  return output.join('\n') || 'No remaining changes for this file. Refresh Repos.';
}

export async function scanCheckout({spaceId,spaceName,machine,cwd},exec,current = () => true) {
  const git = (args,dir) => exec('git',args,{cwd:dir,on:machine,timeout:12000});
  const location = await git(['rev-parse','--path-format=absolute','--show-toplevel'],cwd);
  if (!current()) return null;
  if (location.code !== 0) {
    if (/not a git repository|不是\s*git\s*(仓库|倉庫|版本库|版本庫)/i.test(location.stderr)) return null;
    throw Error(location.stderr || 'Cannot find the repository');
  }
  const top = location.stdout.replace(/\n$/, '');
  if (!top) throw Error('Missing Git root');
  const result = await git(statusArgs,top);
  if (result.code !== 0) throw Error(result.stderr || 'Cannot read Git status');
  return {key:JSON.stringify([machine,top]),top,machine,spaceId,spaceName,cwd,at:Date.now(),...parsePorcelain(result.stdout)};
}
