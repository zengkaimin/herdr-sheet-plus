import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {loadView} from './view.mjs';
import {spawnSync} from 'node:child_process';
import {parsePorcelain, statusArgs, fileDiff} from '../mods/git-sweep/status.js';
import {findPreview,identifyPreview} from '../mods/link-opener/slots.js';

const moduleText=readFileSync('mods/git-sweep/ports.js','utf8').replace(/^import .*$/m,'const window = () => ({platform:"macos"});');
const {scanDevPorts,stopVerified,portsReleased}=await import('data:text/javascript;base64,'+Buffer.from(moduleText).toString('base64'));
const roots=[{spaceId:'a',spaceName:'A',dir:'/app'}];
const scan=(host='*',start='15',cmd='node /app/node_modules/vite/bin/vite.js',extra='')=>scanDevPorts(roots,async (bin,args)=>({code:0,stdout:bin==='ps'?(' 123 Fri Dec 18 11:30:'+start+' 2026 '+cmd+'\n'):args[0]==='-a'?'p123\nn/app\n':'COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\nnode 123 me 10u IPv4 xxx 0t0 TCP '+host+':3000 (LISTEN)\n'+extra}),null,'macmini.sgponte');
test('Repos ignores past completion records and reveals one Diff action on hover or expansion',()=>{
  const labels=[];
  const element=()=>{
    const node=new Proxy({}, {get:(_,key)=>(...args)=>{
      if (key==='when' && args[0]) args[1](node);
      if (key==='child' && typeof args[0]==='string') labels.push(args[0]);
      return node;
    }});
    return node;
  };
  const Sweep=loadView('git-sweep',{
    div:element,h_flex:element,v_flex:element,svg:element,projectMark:element,readable:()=>'',
    theme:()=>({}),props:()=>({}),machines:()=>[],spaces:()=>[],panes:()=>[],resolveSpace:()=>({id:'a',name:'Demo'}),
    shared:key=>{assert.notEqual(key,'sheet.reviews');return [];},
  });
  const view=new Sweep();
  const repo={key:'checkout',spaceName:'Demo',spaceIds:['a','b'],spaceId:'a',
    ...parsePorcelain('## main...origin/main\0 M src/task.js\0')};
  Object.assign(view,{wasVisible:true,items:[repo],ports:[],failures:[],expanded:new Set()});
  for (const mode of ['normal','hover','expanded']) {
    labels.length=0;
    view.hovered=mode==='hover'?'repo:checkout':null;
    if (mode==='expanded') view.expanded.add(repo.key);
    view.render({});
    assert.equal(labels.filter(x=>x==='Demo').length,1);
    assert.equal(labels.filter(x=>x==='Diff').length,mode==='normal'?0:1);
    assert.equal(labels.includes('Ready for Review'),false);
  }
});

test('Git classification separates changes, sync and unknown tracking',()=>{
  for (const [header,dirty,attention,sync] of [['main...origin/main',false,false,''],['main...origin/main [ahead 2]',false,true,''],['main...origin/main [behind 1]',false,true,''],['topic',false,true,'No upstream'],['topic...origin/topic [gone]',false,true,'Upstream gone'],['HEAD (no branch)',false,true,'Detached'],['main...origin/main\0 M file',true,true,'']]) {
    const x=parsePorcelain('## '+header+'\0'); assert.deepEqual([x.dirty,x.needsAttention,x.sync],[dirty,attention,sync]);
  }
  assert.throws(()=>parsePorcelain(''));
});
test('real Git uses exact paths with spaces, unicode and glob metacharacters',async t=>{
  const top=mkdtempSync('/tmp/sheet-diff-');t.after(()=>rmSync(top,{recursive:true,force:true}));
  const exec=(cmd,args,{cwd=top}={})=>{const r=spawnSync(cmd,args,{cwd,encoding:'utf8'});return {...r,code:r.status}};
  assert.equal(exec('git',['init','-q']).code,0);
  writeFileSync(top+'/other','unrelated');writeFileSync(top+'/文件 [x].txt','wanted');
  const state=()=>parsePorcelain(exec('git',statusArgs).stdout);
  const target=()=>state().files.find(x=>x.path==='文件 [x].txt');
  assert.equal(target().untracked,true); assert.match(await fileDiff({top},target(),exec),/\+wanted/);
  assert.equal(exec('git',['add','--','.']).code,0);
  const diff=await fileDiff({top},target(),exec);assert.match(diff,/\+wanted/);assert.doesNotMatch(diff,/unrelated/);
  writeFileSync(top+'/文件 [x].txt','more');
  const both=await fileDiff({top},target(),exec);assert.match(both,/Staged/);assert.match(both,/Unstaged/);assert.match(both,/\+more/);
});
test('closed and repurposed spaces cannot authorize cached roots',()=>{
  const Sweep=loadView('git-sweep',{home:()=>'/home'});
  const state=new Sweep(), old=[{spaceIds:['a'],top:'/app'}];
  assert.deepEqual(state.buildRoots(null,[],[],old),[]);
  const s={id:'a',tabs:[{id:1}]};
  const roots=state.buildRoots(null,[s],[{tab:1,cwd:'/other'}],old);
  assert.deepEqual(roots.map(r=>[r.dir,r.checkout]),[['/other',false]]);
  assert.equal(state.buildRoots(null,[s],[{tab:1,cwd:'/app'}],old)[0].checkout,true);
});
test('listener scope, Ponte and shared processes',async()=>{
  assert.equal((await scan())[0].ponte,'http://macmini.sgponte:3000');assert.equal((await scan('127.0.0.1'))[0].ponte,null);
  assert.equal((await scan('[::1]'))[0].url,'http://[::1]:3000');assert.deepEqual(await scan('*','15','node helper.js'),[]);
  assert.deepEqual(await scan('*','15','node helper.js --label vite'),[]);
  assert.equal((await scan('*','15',undefined,'node 123 me 11u IPv6 xxx 0t0 TCP *:52000 (LISTEN)\n'))[0].canStop,false);
  assert.equal((await scan('*','15',undefined,'node 123 me 11u IPv6 xxx 0t0 TCP *:3001 (LISTEN)\n'))[0].canStop,false);
});
test('changed identity cancels the whole operation before TERM, failed TERM is visible',async()=>{
  assert.equal(await portsReleased([{port:3000}],async()=>({code:0,stdout:'p5678',stderr:''})),false);
  assert.equal(await portsReleased([{port:3000}],async()=>({code:1,stdout:'',stderr:''})),true);
  const before=await scan();const calls=[];const record=async(...args)=>{calls.push(args);return {code:0}};
  for(const now of [()=>scan('*','16'),()=>scan('127.0.0.1'),()=>[],()=>scan('*','15','vite --host')]) await assert.rejects(stopVerified(before,now,record));
  assert.equal(calls.length,0);await stopVerified(before,()=>scan(),record);assert.deepEqual(calls[0].slice(0,2),['kill',['-TERM','123']]);
  await assert.rejects(stopVerified(before,()=>scan(),async()=>({code:1})));
});
test('preview slots never cross tabs, pins or ambiguous pane identities',()=>{
  const panes=['one','two','three'].map((pane,i)=>({pane,tab:i===2?'b':'a',mod:'link-opener'}));
  const slots={x:{...panes[0],keep:true,file:'x'},y:{...panes[1],file:'y'}};
  assert.equal(findPreview(slots,panes,'a','x')[0],'x');assert.equal(findPreview(slots,panes,'a','z')[0],'y');
  assert.equal(findPreview(slots,panes.map(p=>({...p,tab:'b'})),'a','x'),undefined);
  assert.equal(findPreview(slots,panes,'b','x'),undefined);assert.equal(identifyPreview({tab:'a'},slots,panes),null);
  assert.equal(identifyPreview({tab:'a',before:['one']},slots,panes),null);
  assert.equal(identifyPreview({slot:'pending'},{pending:{tab:'a',before:['one']}},panes),'two');
});
