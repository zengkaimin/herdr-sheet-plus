import test from 'node:test';
import assert from 'node:assert/strict';
import * as hosts from '../mods/sheet-side-plus/machines.js';
import * as tasks from '../mods/sheet-side-plus/tasks.js';
import {elements,loadParts,loadView} from './view.mjs';

const noop=()=>{};
function fixture() {
  const ui=elements(), calls=[],values={'sheet.recentPanes':['p0','p2','p1']};
  const sp=[null,'mini','mini'].map((machine,i)=>({id:'s'+i,name:i===2?'Docs':'Acme',branch:'main',
    machine,active:i===0,tabs:[{id:'tab'+i,panes:1}]}));
  const ps=sp.map((s,i)=>({pane:'p'+i,terminal:(s.machine?'mini/':'')+'t'+i,tab:s.tabs[0].id,name:'修复导航',cwd:'/work/'+s.name,branch:'main'}));
  const slots=[{name:null,layout:'ready'},{name:'mini',layout:'ready'},{name:'build',layout:'unavailable'}];
  const deps={...ui,...hosts,...tasks,spaces:()=>sp,panes:()=>ps,focused:noop,agents:()=>[],terminals:()=>[],machines:()=>slots,
    checking:()=>false,window:()=>({}),run:(...args)=>calls.push(args),shared:k=>values[k],setShared:(k,v)=>values[k]=v,
    props:()=>({}),closeOverlay:noop,notify:n=>calls.push(n.title)};
  const {SidebarMenu}=loadParts('sheet-side-plus/menus',deps,['SidebarMenu']);
  const menu=Object.create(SidebarMenu.prototype);
  menu.coreMachines=[{name:'build',state:'needs_login'},{name:'mini',state:'connected'}];
  return {ui,calls,values,sp,ps,slots,deps,menu};
}

test('removing the active machine uses the focused tab without guessing or changing the core selection',()=>{
  const {deps,sp,slots,calls}=fixture();
  const focus={space:'s0',tab:'tab0',pane:'p0'};
  sp[0].active=false;
  sp[0].tabs[0].active=true;
  sp[1].active=true;
  slots[1].layout='unavailable';
  assert.equal(tasks.withFocusedSpace(sp,focus),sp);
  sp.splice(1);slots.splice(1);
  assert.equal(tasks.withFocusedSpace(sp,{...focus,tab:'old'}),sp);
  assert.equal(tasks.withFocusedSpace(sp,{...focus,space:'s1'}),sp);
  assert.equal(tasks.withFocusedSpace(sp,null),sp);
  assert.equal(tasks.withFocusedSpace(sp,focus)[0].active,true);
  assert.equal(sp[0].active,false);
  deps.focused=()=>focus;
  const Picker=loadView('picker-plus',deps);
  const rows=Object.assign(new Picker(),{filter:''}).rows();
  assert.ok(rows.find(r=>r.pane==='p0')?.w.active);
  assert.deepEqual(calls,[]);
});

test('a membership change refreshes the machine list once and retires a slow older reply',async()=>{
  const {deps,slots}=fixture();
  const pending=[],jobs=[];
  const cx={notify:noop,spawn:f=>jobs.push(f(cx))};
  const hc=()=>new Promise(done=>pending.push(machines=>done({code:0,stdout:JSON.stringify({machines})})));
  const {SpaceList}=loadParts('sheet-side-plus/spaces',{...deps,hc},['SpaceList']);
  const list=Object.assign(Object.create(SpaceList.prototype),{machines:[],reconnecting:{}});
  list.syncMachines(slots,cx);
  list.syncMachines([...slots].reverse(),cx);
  slots[1].layout='unavailable';
  list.syncMachines(slots,cx);
  assert.equal(pending.length,1);
  slots.splice(1,1);
  list.syncMachines(slots,cx);
  assert.equal(pending.length,2);
  pending[1]([]);await jobs[1];
  pending[0]([{name:'mini',state:'connected'}]);await jobs[0];
  assert.deepEqual(list.machines,[]);
});

test('identical cross-machine picker results disclose their host and accept @host',()=>{
  const {deps,ui}=fixture();
  const Picker=loadView('picker-plus',deps);
  const picker=Object.assign(new Picker(),{filter:'acme',scroll:0});
  picker.render();
  assert.equal(ui.labels.filter(x=>x==='Acme').length,2);
  assert.ok(ui.labels.includes('@mini'));
  for(const [filter,pane] of [['@MINI 修复 acme','p1'],['@local acme','p0'],['docs @min','p2']]){
    picker.filter=filter;
    assert.deepEqual(picker.rows().filter(r=>r.pane).map(r=>r.pane),[pane]);
  }
  picker.filter='';
  assert.deepEqual(picker.rows().filter(r=>r.kind==='space').map(r=>r.machine),[null,'mini']);
});

test('cached panes on a dropped transport stay out of search, counts, and navigation until ready',()=>{
  const {deps,sp,slots,ui}=fixture();
  sp[0].active=false;
  sp[1].active=true;
  const rows=sp.map((s,i)=>({space:s.id,pane:'p'+i,address:'t'+i,status:i?'blocked':'working'}));
  deps.agents=()=>rows;
  const Picker=loadView('picker-plus',deps);
  const picker=Object.assign(new Picker(),{filter:'@mini',scroll:0});
  const live=()=>tasks.connectedAgents(rows,tasks.connectedSpaces(sp,slots));
  for (const layout of ['unavailable','loading']) {
    slots[1].layout=layout;
    assert.deepEqual(live().map(a=>a.pane),['p0']);
    assert.equal(tasks.nextAgent(live(),'blocked','t0'),undefined);
    picker.filter='@mini';picker.render();
    assert.deepEqual(picker.rows(),[]);
    assert.ok(ui.labels.includes(layout==='unavailable'?'mini · Offline':'mini · Loading…'));
    picker.filter='';
    assert.ok(picker.rows().every(r=>r.kind!=='new' && !r.machine && !r.w?.machine));
  }
  slots[1].layout='ready';
  assert.equal(tasks.nextAgent(live(),'blocked','t0').pane,'p1');
  picker.filter='@mini';
  assert.deepEqual(picker.rows().filter(r=>r.pane).map(r=>r.pane),['p1','p2']);
});

test('when the picker scrolls beyond the project heading, keep the selected remote visible',()=>{
  const {deps,ui}=fixture();
  const Picker=loadView('picker-plus',deps);
  const picker=Object.assign(new Picker(),{filter:'@mini',scroll:0,listHeight:42});
  const selected=picker.select(picker.rows().filter(r=>r.pane),1);
  picker.render();
  assert.ok(ui.labels.includes('@mini · '+selected.w.name));
  assert.ok(ui.labels.includes('2 / 2'));
});

test('an exact offline alias cannot fall through to a different matching host',()=>{
  const {deps,slots,sp}=fixture();
  slots.push({name:'mini-prod',layout:'ready'});
  slots[1].layout='unavailable';
  sp[2].machine='mini-prod';
  const Picker=loadView('picker-plus',deps);
  const picker=Object.assign(new Picker(),{filter:'@mini'});
  assert.deepEqual(picker.rows(),[]);
  picker.filter='@mini-prod';
  assert.equal(picker.rows().find(r=>r.kind==='ctx').pane,'p2');
});

test('remote helpers without panes count only while their own machine is connected',()=>{
  const {deps,slots}=fixture();
  deps.agents=()=>[{address:'t0',space:'s0',pane:'p0',status:'working'}];
  deps.terminals=()=>[{address:'t0',state:'live'},
    {address:'mini/t8',state:'live',parent:'t0',status:'blocked'},
    {address:'mini/t9',state:'live',parent:'mini/t8',status:'working'}];
  const Picker=loadView('picker-plus',deps);
  const picker=Object.assign(new Picker(),{filter:'@local'});
  const helpers=()=>picker.rows().find(r=>r.pane==='p0').team;
  assert.equal(helpers(),2);
  slots[1].layout='unavailable';
  assert.equal(helpers(),0);
  slots[1].layout='ready';
  assert.equal(helpers(),2);
});

test('machine menu resumes the last live pane, offline or login-required machines do not create spaces',()=>{
  const {calls,values,slots,menu}=fixture();
  const items=menu.machines();
  const mini=items.find(x=>x.label==='mini');
  assert.equal(mini.hint,'Docs');
  mini.action();
  assert.equal(values['sheet.resumeSpace'].space,'s2');
  assert.deepEqual(calls.shift(),['pane.focus',{pane:'p2'}]);
  const build=items.find(x=>x.label==='build');
  assert.equal(build.hint,'Login needed');
  build.action();
  slots[1].layout='unavailable';
  mini.action();
  assert.deepEqual(calls,Array(2).fill(['app.settings',{section:'machines'}]));
});

test('machine handoff restores saved drawer without overriding normal cross-space Repos navigation',()=>{
  const {deps,menu}=fixture();
  const Tabs=loadView('sheet-tabs-plus',{...deps,localStorage:{getItem:()=>'{"s2":"files"}'}});
  const tabs=new Tabs(), actual=[];
  tabs.showPanel=x=>actual.push(x);
  const jump=()=>{tabs.space='s0';tabs.syncPanel({id:'s2'},{hidden:false},{active:'git-sweep'},['files','changes'],{});};
  jump();assert.deepEqual(actual,[]);
  menu.machines().find(x=>x.label==='mini').action();
  jump();jump();assert.deepEqual(actual,['files']);
});

test('both hiding Repos and selecting Files mark that the drawer needs a fresh scan',()=>{
  const {deps,values}=fixture();
  const Tabs=loadView('sheet-tabs-plus',{...deps,localStorage:{getItem:()=>'{}',setItem:noop}});
  const tabs=new Tabs();
  const show=(active,hidden=false)=>tabs.syncPanel({id:'s0'},{hidden},{active},['files','changes'],{});
  show('git-sweep');show('git-sweep');
  assert.equal(values['sheet.reposHidden'],undefined);
  show('git-sweep',true);
  assert.equal(values['sheet.reposHidden'],true);
  delete values['sheet.reposHidden'];
  show('git-sweep');show('files');
  assert.equal(values['sheet.reposHidden'],true);
});

test('the terminal suffix never repeats the machine next to the pane title',()=>{
  const pane={program:{name:'zsh'},terminal:'studio/t1'};
  assert.equal(tasks.taskLabel({machine:'studio'},{panes:2},pane),'zsh · t1');
});

test('agent actions target the clicked terminal, including after focus changes, but never a replacement',()=>{
  const {menu,ps,calls,values}=fixture();
  menu.options={space:'s2',pane:'p2',machine:'mini',address:'mini/t2'};
  const items=menu.agentItems();
  const clip=[];
  items.find(i=>i.label==='Copy machine:path').action({write_to_clipboard:t=>clip.push(t)});
  assert.deepEqual(clip,['mini:/work/Docs']);
  assert.equal(calls.shift(),'Copied project path');
  items[0].action();
  assert.deepEqual(calls[0],['pane.focus',{pane:'p2'}]);
  assert.equal(values['sheet.changesIntent'].space,'s2');
  items[1].action();
  assert.equal(values['sheet.servicesIntent'].pane,'p2');
  menu.launcher={folder:'/work/Docs',choices:[{name:'Pi',run:['pi']}]};
  menu.agentItems()[1].action();
  assert.deepEqual(calls.at(-1),['tab.new',{space:'s2',argv:['pi'],folder:'/work/Docs'}]);
  ps[2].terminal='mini/replaced';
  items[0].action();
  assert.equal(calls.at(-1),'Task no longer available');
});

test('offline group never offers a remote new-space action, folded count stays scoped to one machine',()=>{
  const {deps,sp,slots,ui,menu,calls}=fixture();
  deps.agents=()=>sp.map((s,i)=>({space:s.id,pane:'p'+i,status:'blocked',focused:i===1}));
  Object.assign(deps,loadParts('sheet-side-plus/agent-ui',deps,['statusCounts']));
  const {SpaceList}=loadParts('sheet-side-plus/spaces',deps,['SpaceList']);
  const list=Object.assign(Object.create(SpaceList.prototype),{machines:menu.coreMachines,folded:new Set(['mini']),
    lastOnline:new Map(),reconnecting:{},ordered:()=>[],pressed:null,shown:new Set(sp.map(s=>s.id))});
  list.grouped({},false,sp,slots,{});
  assert.ok(ui.labels.includes('Login needed'));
  assert.ok(!ui.events.has('machine-new-build/on_click'));
  assert.ok(ui.labels.includes('2'));
  ui.events.get('summary-machine-mini-blocked/on_click')({},{stop_propagation:noop});
  assert.deepEqual(calls,[['pane.focus',{pane:'p2'}]]);
});

test('a failed Waiting read cannot display the Done excerpt or trigger render-loop retries',async()=>{
  let result={code:0,stdout:'上一轮验证通过'}, reads=0;
  const {AgentTailCache}=loadParts('sheet-side-plus/agent-ui',{hc:async()=>{reads++;return result},checking:()=>false,window:()=>({})},['AgentTailCache']);
  const tail=new AgentTailCache(true),jobs=[],timers=[];
  const cx={notify:noop,spawn:f=>jobs.push(f(cx)),timer:{after:(_,f)=>timers.push(f)}};
  const a={address:'mini/t1',status:'done',seq:1,pane:'p1'};
  tail.sync([a],cx);await Promise.all(jobs);assert.equal(tail.get(a.address),'上一轮验证通过');
  result={code:1};a.status='blocked';a.seq++;
  tail.sync([a],cx);assert.equal(tail.get(a.address),'');
  await Promise.all(jobs);assert.equal(tail.get(a.address),'Preview unavailable');
  timers[0](cx);
  for(let i=0;i<5;i++) tail.sync([a],cx);
  assert.equal(reads,2);
});

test('late results are discarded after a newer request or terminal removal',async()=>{
  const pending=[],jobs=[];
  const {AgentTailCache}=loadParts('sheet-side-plus/agent-ui',{hc:()=>new Promise(resolve=>pending.push(resolve)),checking:()=>false,window:()=>({})},['AgentTailCache']);
  const tail=new AgentTailCache(true);
  const cx={notify:noop,spawn:f=>jobs.push(f(cx)),timer:{after:noop}};
  const a={address:'mini/t1',status:'done',seq:1,pane:'p1'};
  tail.sync([a],cx);tail.sync([{...a,seq:2,status:'blocked'}],cx);
  pending[1]({code:0,stdout:'是否同意继续执行？'});pending[0]({code:0,stdout:'上一轮验证通过'});
  await Promise.all(jobs);assert.equal(tail.get(a.address),'是否同意继续执行？');
  tail.sync([a],cx);tail.sync([],cx);
  pending[2]({code:0,stdout:'上一轮验证通过'});await Promise.all(jobs);
  assert.equal(tail.get(a.address),'');
});

test('machine return survives removal from ordinary history and rejects a reassigned pane',()=>{
  const {values,menu,calls,ps}=fixture();
  values['sheet.recentPanes']=['p0'];
  values['sheet.lastPanes']={'"mini"':{pane:'p2',tab:'tab2',space:'s2'}};
  menu.machines().find(m=>m.label==='mini').action();
  assert.deepEqual(calls.shift(),['pane.focus',{pane:'p2'}]);
  ps[2].tab='tab0';
  menu.machines().find(m=>m.label==='mini').action();
  assert.deepEqual(calls.shift(),['space.select',{id:'s1'}]);
});

test('machine switch with both Repos drawers visible resets prior service and diff detail',()=>{
  const {deps,menu,values}=fixture();
  const Tabs=loadView('sheet-tabs-plus',{...deps,localStorage:{getItem:()=>'{"s2":"git-sweep"}'}});
  const tabs=new Tabs();
  tabs.space='s0';
  menu.machines().find(x=>x.label==='mini').action();
  tabs.syncPanel({id:'s2'},{hidden:false},{active:'git-sweep'},['files','changes'],{});
  assert.equal(values['sheet.servicesIntent'].reset,true);
  assert.equal(values['sheet.servicesIntent'].space,'s2');
});

test('inserting an offline machine above a selected machine does not move the keyboard target',()=>{
  const {deps,slots,calls,ui}=fixture();
  slots.pop();
  const {SidebarMenu}=loadParts('sheet-side-plus/menus',{...deps,DEFAULT_COLOR:'',icon:ui.svg},['SidebarMenu']);
  const menu=Object.assign(Object.create(SidebarMenu.prototype),{at:0,options:{menu:'machines'}});
  const key=k=>ui.events.get('sheet-side-menu/on_key_down')({key:k},{stop_propagation:noop,notify:noop});
  menu.render({});key('down');
  menu.coreMachines=[{name:'build',state:'needs_login'}];
  menu.render({});key('enter');
  assert.deepEqual(calls,[['pane.focus',{pane:'p2'}]]);
});
