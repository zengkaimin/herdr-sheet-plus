import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {elements,loadParts,loadView} from './view.mjs';
import * as targets from '../mods/git-sweep/targets.js';
import * as status from '../mods/git-sweep/status.js';

const noop=()=>{};
const windows={window:()=>({platform:'macos'})};
const ports=loadParts('git-sweep/ports',windows,['scanDevPorts','stopVerified','portsReleased','ponteHost','checkAddress']);
const tick=()=>new Promise(setImmediate);
function fixture(overrides={}) {
  const ui=elements(),jobs=[],calls=[],shared={};
  const sp=[null,'lab','mini'].map((machine,i)=>({machine,id:'s'+i,name:'Acme',folder:'/work/acme',active:!i,tabs:[{id:'tab'+i}]}));
  const ps=sp.map((s,i)=>({pane:'p'+i,terminal:'t'+i,tab:s.tabs[0].id,cwd:s.folder}));
  const slots=sp.map(s=>({name:s.machine,layout:'ready'}));
  const cx={notify:noop,stop_propagation:noop,focus_handle:()=>({focus:noop}),
    spawn:f=>jobs.push(f(cx)),write_to_clipboard:t=>calls.push(['copy',t])};
  const exec=async (bin,args,opts)=>{
    calls.push([bin,args[0],opts.on]);
    return {code:0,stdout:args[0]==='rev-parse' ? opts.cwd+'\n':'## main...origin/main\0 M hello.js\0'};
  };
  const deps={...ui,...targets,...status,...ports,exec,checking:()=>false,spaces:()=>sp,panes:()=>ps,agents:()=>[],
    machines:()=>slots,props:()=>({}),home:()=>'/me',shared:k=>shared[k],setShared:(k,v)=>shared[k]=v,ScrollHandle:{new:()=>({scroll_to_item:noop})},
    scanDevPorts:async (roots,_,machine=null)=>{calls.push(['ports',machine,roots]);return [];},ponteHost:async()=>null,localPonteHost:async()=>null,
    notify:n=>calls.push(['notify',n.title]),openPortInBrowser:url=>calls.push(['open',url]),run:(...args)=>calls.push(args),...overrides};
  const Sweep=loadView('git-sweep',deps),view=new Sweep();
  return {view,ui,sp,ps,cx,slots,calls,jobs,shared};
}

test('opening a hidden drawer or attaching a workspace never notifies during render',async()=>{
  let hidden=true;
  const {view,cx,jobs,ps}=fixture({props:()=>({bare:true}),layout:()=>({id:'panel',hidden,children:[{id:'panel-body',active:'git-sweep'}]})});
  const renderContext={...cx,notify:()=>assert.fail('GPUI refuses notify in render')};
  view.init({},cx);view.render(renderContext);
  hidden=false;view.render(renderContext);await jobs.at(-1);
  assert.equal(view.completed,3);assert.equal(view.loading,false);
  ps[1].cwd='/tmp/new';view.render(renderContext);await jobs.at(-1);
  assert.equal(view.items.find(i=>i.machine==='lab').top,'/tmp/new');
});

test('a panel hidden between frames reopens on the list and honors a newer task request',async()=>{
  const {view,cx,jobs,shared}=fixture();
  view.init({},cx);await jobs[0];
  view.scope={space:'s1'};view.diff={};view.confirm=[{}];
  shared['sheet.reposHidden']=true;
  view.render(cx);await jobs.at(-1);
  assert.equal(view.diff,null);assert.equal(view.scope,null);assert.equal(view.confirm,null);
  assert.equal(jobs.length,2);assert.equal(shared['sheet.reposHidden'],null);
  view.render(cx);assert.equal(jobs.length,2);
  shared['sheet.reposHidden']=true;
  shared['sheet.servicesIntent']={space:'s2',machine:'mini',pane:'p2',folder:'/work/acme',address:'t2',at:Date.now()};
  view.render(cx);await jobs.at(-1);
  assert.equal(view.scope.machine,'mini');assert.equal(jobs.length,3);
});

test('macOS command-line tools launch python3 as Python',()=>{
  const {serverKind}=loadParts('git-sweep/ports',windows,['serverKind']);
  assert.equal(serverKind('/Library/Developer/Python.app/Contents/MacOS/Python -m http.server 43781 --bind 127.0.0.1'),'Python');
  assert.equal(serverKind('/bin/Python my.py -m http.server 43781'),null);
});

test('two checkouts and their services appear without waiting for the third machine',async()=>{
  let resume;
  const pending=new Promise(resolve=>resume=resolve);
  const {view,cx,jobs,calls,ui}=fixture({exec:async(bin,args,{on,cwd})=>{
    if(on==='lab') await pending;
    return {code:0,stdout:args[0]==='rev-parse'?cwd+'\n':'## main...origin/main\0 M file.js\0'};
  }});
  view.init({},cx);await tick();
  assert.equal(view.loading,true);
  assert.deepEqual(view.items.map(x=>x.machine).sort(),['mini',null].sort());
  assert.deepEqual(calls.filter(c=>c[0]==='ports').map(c=>c[1]).sort(),['mini',null].sort());
  view.render(cx);
  assert.ok(ui.labels.includes('2/3'));assert.ok(ui.labels.includes('Updating lab…'));
  resume();await jobs[0];
  assert.equal(view.loading,false);
  assert.equal(view.items.length,3);
  for(const [,m,roots] of calls.filter(c=>c[0]==='ports')) {
    assert.equal(roots.length,1);
    assert.equal(roots[0].spaceId,'s'+[null,'lab','mini'].indexOf(m));
  }
});

test('offline machines are excluded, failed Git retry is scoped to one workspace',async()=>{
  const seen=[];let fail=true;
  const {view,cx,jobs,ui,slots}=fixture({exec:async(bin,args,{on,cwd})=>{
    seen.push(on);
    if(on==='lab' && fail) throw Error('Lost connection');
    return {code:0,stdout:args[0]==='rev-parse'?cwd:'## main...origin/main\0'};
  }});
  slots[2].layout='unavailable';view.init({},cx);await jobs[0];
  view.render(cx);
  assert.ok(ui.labels.includes('mini · Offline'));
  assert.ok(ui.labels.includes('lab · Acme'));
  assert.ok(!seen.includes('mini'));
  seen.length=0;fail=false;
  ui.events.get('retry-0/on_click')({},cx);
  await jobs.at(-1);
  assert.deepEqual(seen,['lab','lab']);assert.equal(view.items.length,2);assert.equal(view.failures.length,0);
  assert.equal(targets.resolveSpace(view.items.find(r=>r.machine==='lab'),[{id:'s1',machine:'mini'}],[],[]),undefined);
});

test('a late result from a hidden drawer cannot overwrite its replacement', async()=>{
  let visible=true,resume;
  const pending=new Promise(resolve=>resume=resolve);
  const {view,sp,slots,cx,jobs}=fixture({props:()=>({bare:true}),layout:()=>({id:'panel',hidden:!visible,children:[{id:'panel-body',active:'git-sweep'}]}),
    exec:async(bin,args,{cwd})=>args[0]==='rev-parse'?{code:0,stdout:cwd}:cwd==='/before'?pending:{code:0,stdout:'## main...origin/main\0'}});
  sp.splice(1);slots.splice(1);sp[0].folder='/before';sp[0].tabs=[];
  view.init({},cx);await tick();
  visible=false;view.render(cx);
  visible=true;sp[0].folder='/after';view.render(cx);
  await jobs.at(-1);
  resume({code:0,stdout:'## main...origin/main\0 M old\0'});await jobs[0];
  assert.deepEqual(view.items.map(x=>x.top),['/after']);
});

test('Ponte uses verified target syntax, never arbitrary aliases or commands',async()=>{
  const host=(target,extra={})=>ports.ponteHost('mini',async()=>({code:0,stdout:JSON.stringify({machines:[{name:'mini',target,state:'connected',...extra}]})}));
  assert.equal(await host('user@studio.sgponte'),'studio.sgponte');
  assert.equal(await host('macmini'),'macmini.sgponte');
  for(const target of ['node','192.0.2.1','-L','x.sgponte/other','example.com','x.sgponte:42']) assert.equal(await host(target),null);
  assert.equal(await host('studio.sgponte',{via:true}),null);
  assert.equal(await host('studio.sgponte',{state:'needs_login'}),null);
  const checks=[],execute=async (bin,args)=>{checks.push([bin,args]);return {code:0,stdout:'403'}};
  assert.equal(await ports.checkAddress('http://studio.sgponte:3000',execute),'HTTP 403');
  assert.equal(await ports.checkAddress('https://example.org',execute),'Unavailable');
  assert.equal(checks.length,1);
  assert.equal(checks[0][0],'curl');assert.ok(checks[0][1].includes('-sI'));
});

async function remote(host='*',ponte='studio.sgponte'){
  const roots=[{spaceId:'s2',spaceName:'Acme',dir:'/work/acme'}];
  const execute=async(bin,args,opts)=>{
    assert.equal(opts.on,'mini');
    if(bin==='ps') {assert.equal(args[2],'123');return {code:0,stdout:' 123 Fri Dec 18 11:30:15 2026 node vite.js\n'};}
    if(args[0]==='-a') return {code:0,stdout:'p123\nn/work/acme\np124\nn/unrelated\n'};
    return {code:0,stdout:'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\nnode 123 me 10u IPv4 xxx 0t0 TCP '+host+':3000 (LISTEN)\nnode 124 me 11u IPv4 xxx 0t0 TCP *:3100 (LISTEN)\n'};
  };
  return (await ports.scanDevPorts(roots,execute,'mini',ponte))[0];
}

test('remote listeners never issue local Stop or open a remote loopback address on this computer',async()=>{
  const {view,ui,calls,cx}=fixture();
  view.stopping=new Set();view.checks=new Map();
  const loop=await remote('127.0.0.1');
  assert.equal(loop.ponte,null);assert.equal(loop.canStop,false);
  view.portRow(loop,{});ui.events.get('port-s2-3000/on_click')({},cx);
  assert.equal(view.optionsFor,loop.key);assert.deepEqual(calls,[]);
  view.portMenu(loop,{});assert.ok(!ui.labels.includes('Check'));
  const p=await remote();
  view.portRow(p,{});ui.events.get('port-s2-3000/on_click')({},cx);
  assert.deepEqual(calls,[['open','http://studio.sgponte:3000']]);
  const fail=()=>assert.fail('no local process action');
  await assert.rejects(ports.stopVerified([{...p,canStop:true}],fail,fail),/read-only/);
  assert.equal(await ports.portsReleased([p],fail),false);
});

test('agent service view filters by both machine and checkout, and can return to the full list',async()=>{
  const service=await remote();
  const {view,ui,cx,jobs,shared}=fixture({scanDevPorts:async(_,__,machine)=>machine==='mini'?[service,{...service,spaceName:'Elsewhere',key:'other',cwd:'/other',ownerDir:'/other'}]:[]});
  shared['sheet.servicesIntent']={space:'s2',pane:'p2',machine:'mini',address:'t2',folder:'/work/acme',at:Date.now()};
  view.init({},cx);view.render(cx);await Promise.all(jobs);ui.labels.length=0;view.render(cx);
  assert.ok(ui.labels.includes('Ponte'));assert.ok(!ui.labels.includes('Elsewhere'));
  assert.ok(ui.labels.includes('mini · Acme'));
  assert.ok(!ui.labels.includes('Stop'));assert.ok(!ui.labels.includes('Changes'));
  ui.events.get('services-back/on_click')({},cx);view.render(cx);
  assert.ok(ui.labels.includes('Changes'));
  assert.ok(ui.labels.includes('Elsewhere'));
});

test('local address checks target the local listener even on a Mac with Ponte',async()=>{
  const {localPonteHost}=loadParts('git-sweep/ports',windows,['localPonteHost']);
  assert.equal(await localPonteHost(async()=>({code:0,stdout:'Work-MacBook\n'})),null);
  assert.equal(await localPonteHost(async()=>({code:0,stdout:'Mac-mini\n'})),'macmini.sgponte');
  const checks=[];
  const {view,ui,cx}=fixture({checkAddress:async url=>checks.push(url)});
  view.checks=new Map();
  const port={...await remote(),machine:null,ponte:'http://macmini.sgponte:3000'};
  view.portMenu(port,{});
  ui.events.get('port-check/on_click')({},cx);
  assert.deepEqual(checks,['http://127.0.0.1:3000']);
});

test('an in-flight scan cannot return old rows after reconnect or a change of checkout',async()=>{
  let resume;
  const pending=new Promise(resolve=>resume=resolve);
  const {view,slots,ps,cx,jobs}=fixture({exec:async(bin,args,{on,cwd})=>{
    if(on==='lab' && cwd==='/work/acme' && args[0]!=='rev-parse') await pending;
    return {code:0,stdout:args[0]==='rev-parse'?cwd:'## main...origin/main\0'};
  }});
  view.init({},cx);await tick();
  slots[1].layout='unavailable';view.render(cx);
  slots[1].layout='ready';ps[1].cwd='/work/new';view.render(cx);
  await tick();resume();await Promise.all(jobs);
  assert.equal(view.items.find(x=>x.machine==='lab').top,'/work/new');
  ps[1].cwd='/work/next';view.render(cx);await jobs.at(-1);
  assert.equal(view.items.find(x=>x.machine==='lab').top,'/work/next');
});

test('a nested Git worktree in a second pane stays separate without a status row',async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'sweep-wt-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const child=join(dir,'.trees','fix'), server=join(child,'web');
  const git=(cmd,args,{cwd,on})=>{
    assert.equal(on,null);
    const r=spawnSync(cmd,args,{cwd,encoding:'utf8',env:{PATH:process.env.PATH,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
    assert.equal(r.status,0,r.stderr);return {code:r.status,stdout:r.stdout};
  };
  for(const args of [['init','-q'],['-c','user.name=Test','-c','user.email=test@localhost','commit','-q','--allow-empty','-m','fixture'],
    ['worktree','add','-q','--detach',child,'HEAD']]) git('git',args,{cwd:dir,on:null});
  mkdirSync(server);
  const machine=null,scope={machine,folder:dir};
  const actual={machine,cwd:server,ownerDir:server,projectRoot:null};
  const implicit={machine,cwd:server,ownerDir:dir,projectRoot:dir};
  const rows=await targets.verifyServices([actual,implicit],scope,git);
  assert.equal(rows.length,1);
  assert.equal(targets.belongsToTask(scope,dir,rows[0]),false);
  scope.folder=child;
  const [same]=await targets.verifyServices(rows,scope,git);
  assert.equal(targets.belongsToTask(scope,child,same),true);
  assert.equal(targets.belongsToTask({machine:'other'},child,same),false);
  const [uncertain]=await targets.verifyServices([same],scope,async()=>{throw Error('Git unavailable')});
  assert.equal(targets.belongsToTask(scope,child,uncertain),false);
  assert.equal(targets.belongsToTask(scope,server,uncertain),true);

  // Exercise discovery end to end: only the first pane has a Git status row.
  const execute=(cmd,args,opts)=>{
    if(cmd==='git') return git(cmd,args,opts);
    if(cmd==='ps') return {code:0,stdout:' 123 Fri Dec 18 11:30:15 2026 node /pkg/vite.js\n'};
    assert.equal(cmd,'lsof');
    return {code:0,stdout:args[0]==='-a'?'p123\nn'+server+'\n':
      'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\nnode 123 me 10u IPv4 xxx 0t0 TCP 127.0.0.1:3000 (LISTEN)\n'};
  };
  const {view,ps,sp,cx,jobs,slots,ui}=fixture({exec:execute,scanDevPorts:ports.scanDevPorts});
  sp.splice(1);slots.splice(1);ps.splice(1);
  sp[0].folder=ps[0].cwd=dir;
  ps.push({pane:'child',tab:'tab0',terminal:'other',cwd:child});
  view.init({},cx);await jobs[0];
  assert.deepEqual(view.items.map(x=>x.top),[dir]);
  assert.equal(view.ports.length,0);
  for(const target of [ps[1],ps[0]]) {
    view.scope={machine,space:'s0',folder:target.cwd,pane:target.pane,address:target.terminal};
    await view.updatePorts();
    ui.labels.length=0;
    view.render(cx);
    assert.equal(ui.labels.includes('Running ports'),target===ps[1]);
    assert.ok(ui.labels.includes(target===ps[1]?'Acme / fix':'Acme'));
    if(target===ps[1]) {
      assert.equal(view.ports[0].projectRoot,child);
      assert.equal(view.ports[0].canStop,true);
    } else assert.equal(view.ports.length,0);
  }
});

test('a disconnect and identical reconnect during a diff must re-scan on Back',async()=>{
  let release,waiting=true;
  const blocked=new Promise(r=>release=r);
  const {view,cx,jobs,slots,ui}=fixture({
    fileDiff:async()=>'+ok',
    scanDevPorts:async(_,__,machine)=>{if(machine==='lab' && waiting) await blocked;return []}
  });
  view.init({},cx);await tick();
  const item=view.items[0];
  view.showDiff(item,item.files[0],cx);
  slots[1].layout='unavailable';view.render(cx);
  slots[1].layout='ready';view.render(cx);
  assert.equal(view.needsScan,true);
  waiting=false;release();await Promise.all(jobs);
  ui.events.get('repo-diff/on_key_down')({key:'escape'},cx);
  view.render(cx);await jobs.at(-1);
  assert.equal(view.needsScan,false);
  assert.equal(view.pendingHosts.size,0);
  assert.equal(view.completed,3);
});

test('retiring the original terminal cancels a scoped stop before checking any PID',async()=>{
  const {view,cx,jobs,ps,ui,shared}=fixture();
  view.init({},cx);await jobs[0];
  view.scope={space:'s0',pane:'p0',address:'t0',machine:null,folder:'/work/acme'};
  view.confirm=[{key:'one'}];
  ps[0].terminal='new';
  view.render(cx);
  assert.equal(view.confirm,null);assert.ok(ui.labels.includes('Task folder unavailable.'));
  shared['sheet.servicesIntent']={space:'s1',reset:true,at:Date.now()};
  view.diff={};view.render(cx);assert.equal(view.diff,null);assert.equal(view.scope,null);
  await jobs.at(-1);
});

test('diff navigation spans more than 12 files, is bounded and ignores slow previews',async()=>{
  let resume;
  const first=new Promise(resolve=>resume=resolve);
  const {view,calls,ui,jobs,cx}=fixture({fileDiff:async(item,f)=>f.path==='11.js'?first:'contents '+f.path});
  view.init({},cx);await jobs[0];
  const item=view.items.find(r=>r.machine==='mini');
  item.files=Array.from({length:13},(_,i)=>({path:i+'.js'}));
  view.showDiff(item,item.files[11],cx);view.render(cx);
  assert.ok(ui.labels.includes('mini'));assert.ok(ui.labels.includes('12 / 13'));
  ui.events.get('repo-diff/on_key_down')({key:'j'},cx);await jobs.at(-1);
  resume('stale');await Promise.all(jobs);
  view.render(cx);
  assert.deepEqual(view.diff.lines,['contents 12.js']);
  ui.events.get('repo-diff/on_key_down')({key:'right'},cx);
  assert.equal(view.diff.file.path,'12.js');
  ui.events.get('copy-file/on_click')({},cx);ui.events.get('copy-diff/on_click')({},cx);
  assert.deepEqual(calls.filter(x=>x[0]==='copy'),[['copy','12.js'],['copy','contents 12.js']]);
  ui.events.get('repo-diff/on_key_down')({key:'escape'},cx);assert.equal(view.diff,null);
});
