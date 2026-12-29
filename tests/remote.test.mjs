import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,truncateSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as remote from '../mods/link-opener/remote.js';
import * as slots from '../mods/link-opener/slots.js';
import {elements,loadParts,loadView} from './view.mjs';

const noop=()=>{};
const tiny='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
test('remote paths resolve against the clicked terminal and handle diagnostic suffixes',()=>{
  const path=(raw,line)=>remote.remotePath({raw,line},'/work/app','/home/studio');
  assert.equal(path('docs/file.ts:9:2',9),'/work/app/docs/file.ts');
  for(const suffix of [':3',':3-4','#L3','#L3-L6','#L3-6'])
    assert.equal(path('/work/a.py'+suffix,3),'/work/a.py');
  assert.equal(path('~/src/file.ts'),'/home/studio/src/file.ts');
  assert.equal(path('file://localhost/a%20b/文档.md'),'/a b/文档.md');
  assert.equal(path('file:///work/file.ts:9'),'/work/file.ts:9');
  assert.equal(remote.remotePath({raw:'src/file.ts'},null),null);
  for(const raw of ['','file://studio/file.ts','file:///%00a.ts','file:///bad%zz','https://x/a.ts','~user/a.ts','//x/a.ts','a\nb.ts'])
    assert.equal(path(raw),null,raw);
});

test('the Unix reader treats filenames as data and bounds remote image transfers',{skip:process.platform==='win32'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'sheet-preview-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"中文 ' \" $(printf bad) $HOME.png");
  const exec=(command,args,opts)=>{
    assert.equal(opts.on,'studio');
    assert.equal(command,'sh');
    assert.equal(args[3],file);
    assert.ok(!args[1].includes(file));
    const r=spawnSync(command,args,{encoding:'utf8',maxBuffer:8*1024*1024});
    return {...r,code:r.status};
  };
  const bytes=readFileSync('preview.png');
  writeFileSync(file,bytes);
  const result=await remote.remoteImage('studio',file,exec);
  assert.equal(result.ext,'png');
  assert.deepEqual(Buffer.from(result.bytes),bytes);
  writeFileSync(file,'Plain text');
  await assert.rejects(remote.remoteImage('studio',file,exec),/unsupported/);
  truncateSync(file,5*1024*1024+1);
  await assert.rejects(remote.remoteImage('studio',file,exec),/exceeds/);
  rmSync(file);
  await assert.rejects(remote.remoteImage('studio',file,exec),/Cannot read/);
});

test('partial or corrupted base64 never becomes a preview',async()=>{
  for(const stdout of ['10\niVBORw0KGgo=', '8\niVBORw0KGgo=', '8\niVBORw0KGgo=other', '8\n???', '8\niVBORw0KGgoA', 'not a file'])
    await assert.rejects(remote.remoteImage('studio','/demo.png',async()=>({code:0,stdout})),/unsupported/);
});

function fixture(overrides={}) {
  const ui=elements(),events=[],memory={},state={};
  const source={machine:'studio',cwd:'/work/app',terminal:'studio/t1',pane:'p',tab:'t',space:'s'};
  const sp=[{machine:'studio',id:'s',active:true,tabs:[{id:'t',active:true}]}];
  const ps=[{...source}];
  const deps={...ui,...slots,...remote,spaces:()=>sp,panes:()=>ps,machines:()=>[{name:'studio',layout:'ready'}],checking:()=>false,window:()=>({platform:'macos'}),
    setShared:(k,v)=>state[k]=v,shared:k=>state[k],appHome:()=>'/test-client',home:()=>'/test-home',
    localStorage:{getItem:k=>memory[k],setItem:(k,v)=>memory[k]=v,removeItem:k=>delete memory[k]},
    run:(...args)=>events.push(args),notify:n=>events.push(['toast',n]),mkdir:noop,readdir:async()=>[],exists:async()=>false,
    writeFile:async path=>events.push(['snapshot',path]),openOverlay:x=>events.push(['open',x]),
    exec:async(bin,args,opts)=>{events.push([bin,opts.on]);return {code:0,stdout:bin==='pwd'?'/users/remote\n':Buffer.from(tiny,'base64').length+'\n'+tiny}},
    ...overrides};
  const {handleLink}=loadParts('link-opener/link',deps,['handleLink']);
  const click=(raw,props={})=>handleLink({source,link:{kind:'file',path:null,raw,...props}});
  return {source,events,state,memory,ps,sp,click,deps,ui};
}

test('remote source opens in a transient dialog, SVG stays text, and home belongs to the remote',async()=>{
  const {click,events,memory,state}=fixture();
  assert.equal(await click('~/code/main.js:2:4',{line:2,column:4}),'handled');
  assert.deepEqual(events[0],['pwd','studio']);
  assert.deepEqual(events[1][1].props,{remoteText:true,machine:'studio',file:'/users/remote/code/main.js',line:2,column:4});
  await click('app/icon.svg');assert.equal(events.at(-1)[1].props.remoteText,true);
  assert.equal(events.length,3);
  assert.deepEqual(memory,{});assert.deepEqual(state,{});
});

test('an offline core can retain its last pane but cannot open new files',async()=>{
  const {events,click}=fixture({machines:()=>[{name:'studio',layout:'unavailable'}]});
  await click('docs/file.js');
  await click('docs/image.png');
  assert.deepEqual(events.map(e=>e[0]),['toast','toast']);
});

test('a new click, a removed tab or a replacement terminal retires an old transfer',async()=>{
  for(const change of ['text','image','tab','terminal']) {
    let resume;
    const f=fixture({remoteImage:async(_m,path)=>path.endsWith('a.png')
      ? new Promise(resolve=>resume=()=>resolve({ext:'png',bytes:[1]})) : {ext:'png',bytes:[2]}});
    const first=f.click('img/a.png');
    if(change==='tab') f.sp[0].tabs[0].active=false;
    if(change==='terminal') f.ps[0].terminal='studio/t9';
    if(change==='text') await f.click('src/b.ts');
    if(change==='image') await f.click('img/b.png');
    resume();await first;
    const splits=f.events.filter(e=>e[0]==='pane.split');
    assert.equal(splits.length,change==='image'?1:0);
    if(splits.length) assert.equal(f.state['sheet.previews'][splits[0][1].props.slot].file,'/work/app/img/b.png');
    assert.deepEqual(f.memory,{});
  }
});

test('Keep preserves a previous generation of the same file and never borrows another machine’s slot',async()=>{
  const {click,events,ps,state}=fixture();
  await click('artifacts/hero.png');
  const {props:split}=events.find(e=>e[0]==='pane.split')[1];
  assert.deepEqual(Object.keys(split),['slot']);
  const props=state['sheet.previews'][split.slot];
  assert.equal(props.machine,'studio');assert.ok(props.cached.startsWith('link-preview/'));
  ps.push({pane:'preview',tab:'t',mod:'link-opener'});
  state['sheet.previews']={x:{...props,pane:'preview',keep:true}};
  await click('artifacts/hero.png');
  assert.deepEqual(events.at(-1),['pane.focus',{pane:'preview'}]);
  for (const machine of ['studio','other',null]) {
    const hit=slots.findPreview(state['sheet.previews'],ps,'t',props.file,'new',machine);
    assert.equal(hit,undefined);
  }
  state['sheet.previews'].x.keep=false;
  assert.equal(slots.findPreview(state['sheet.previews'],ps,'t',props.file,'new','studio')[0],'x');
  assert.equal(slots.findPreview(state['sheet.previews'],ps,'t',props.file,'new','other'),undefined);
});

test('read-only editor selects the requested UTF-16 range and releases its state on close',async()=>{
  const p={machine:'studio',remoteText:true,overlay:'test',file:'/app/首页.ts',line:2,column:3};
  let selection,options,released=false;
  const text='第一行\r\n  const 内容 = "🌕";\r\n';
  const {deps,ui,state}=fixture({props:()=>p,
    readTextFile:async(path,{on})=>{assert.equal(on,'studio');assert.equal(path,p.file);return text},
    EditorState:{new:o=>{options=o;return {set_selected_range:v=>selection=v,focus:noop,release:()=>released=true}}}});
  const Preview=loadView('link-opener',{...deps,Editor:{new:ui.div}});
  const view=new Preview(),jobs=[];
  const cx={notify:noop,spawn:f=>jobs.push(f(cx)),focus_handle:()=>({focus:noop})};
  view.init({},cx);await jobs[0];view.render(cx);
  assert.equal(options.readonly,true);
  assert.equal(text.slice(selection.start,selection.end),'const 内容 = "🌕";');
  assert.equal(remote.lineRange(text,23,2),null);
  assert.deepEqual(state,{});assert.ok(ui.labels.includes('Read only'));
  view.close();assert.equal(released,true);
});

test('a restored split with a missing cache gives recovery guidance and can reload the same path',async()=>{
  const p={tab:'t',slot:'x',file:'/a.png',cached:'link-preview/a.png',machine:'studio'};
  let present=false;
  const {deps,ui,ps,state}=fixture({props:()=>p,exists:async()=>present,window:()=>({platform:'linux'})});
  ps.push({pane:'preview',mod:'link-opener',tab:'t'});
  state['sheet.previews']={x:{...p,pane:'preview'}};
  const Preview=loadView('link-opener',{...deps,image:ui.div}),view=new Preview(),jobs=[];
  const cx={notify:noop,spawn:f=>jobs.push(f(cx))};
  view.size={width:350,height:270};
  view.render(cx);await jobs[0];view.render(cx);
  assert.ok(ui.labels.some(l=>l.includes('Snapshot unavailable')));
  present=true;state['sheet.previews'].x.revision='again';
  ui.labels.length=0;view.render(cx);await jobs.at(-1);view.render(cx);
  assert.equal(view.missing,false);
  assert.ok(!ui.labels.some(l=>l.includes('Snapshot unavailable')));
  assert.ok(!ui.labels.some(l=>l==='Finder'||l==='Open'));
});

test('props from another screen never identify a local pane or enable local file operations',()=>{
  const foreign={slot:'foreign',pane:'preview',tab:'t',file:'/app/test.png',cached:'other.png',machine:null};
  const {deps,ui,ps,state}=fixture({props:()=>foreign});
  ps.push({pane:'preview',tab:'t',mod:'link-opener'});
  const Preview=loadView('link-opener',deps),view=new Preview();
  view.render({});
  assert.equal(view.id,null);
  assert.deepEqual(state,{});
  assert.ok(!ui.labels.some(l=>['Keep','Open','Finder','×'].includes(l)));
  state['sheet.previews']={foreign};
  view.render({});
  assert.equal(view.id,null,'a local registration cannot bind a remote tab');
});

test('disconnects retain a kept replacement without offering it as a live preview',()=>{
  const slot={pane:'studio/p',tab:'studio/t',machine:'studio',file:'/b.png',cached:'version-b',keep:true};
  const pending={requested:100,tab:'t',before:[]};
  for(const layout of ['loading','unavailable']){
    const kept=slots.retainedSlots({x:slot,y:pending},[],[{name:'studio',layout}],40000);
    assert.deepEqual(kept,{x:slot});
    assert.equal(slots.findPreview(kept,[],'studio/t','/b.png','version-b','studio'),undefined);
    const live=slots.retainedSlots(kept,[{...slot,mod:'link-opener'}],[{name:'studio',layout:'ready'}]);
    assert.equal(live.x.cached,'version-b');assert.equal(live.x.keep,true);
  }
  assert.deepEqual(slots.retainedSlots({x:slot,y:pending},[],[{name:'studio',layout:'ready'}],500),{y:pending});
});

test('a slow local conversion cannot take focus after a code click or a tab switch',async()=>{
  for (const action of ['code','tab']) {
    let finish;
    const gate=new Promise(resolve=>finish=resolve);
    const f=fixture({exec:async bin=>{if(bin.endsWith('sips')) await gate;return {code:0}},
      readFile:async()=>Buffer.from(tiny,'base64'),unlink:noop});
    f.sp[0].machine=f.source.machine=null;
    const job=f.click('a.png',{path:'/tmp/a.png'});
    if (action==='code') await f.click('app.ts',{path:'/tmp/app.ts'});
    else f.sp[0].tabs[0].active=false;
    finish();await job;
    assert.ok(!f.events.some(e=>e[0]==='pane.split'||e[0]==='pane.focus'));
    assert.deepEqual(f.memory,{});
  }
});

test('unchanged converted images outside HOME reuse a pin; changed pixels open a comparison',async()=>{
  let bytes=Buffer.from(tiny,'base64');
  const f=fixture({exec:async()=>({code:0}),readFile:async()=>bytes,unlink:noop});
  f.sp[0].machine=f.source.machine=null;
  const open=()=>f.click('a.png',{path:'/tmp/a.png'});
  await open();
  const slot=Object.values(f.state['sheet.previews'])[0];
  Object.assign(slot,{pane:'one',keep:true});
  f.ps.push({tab:'t',pane:'one',mod:'link-opener'});
  await open();
  assert.deepEqual(f.events.at(-1),['pane.focus',{pane:'one'}]);
  bytes=readFileSync('preview.png');
  await open();
  assert.equal(f.events.at(-1)[0],'pane.split');
  assert.equal(Object.keys(f.state['sheet.previews']).length,2);
});
