import test from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import * as tasks from '../mods/sheet-side-plus/tasks.js';
import {sessionSections, navigationOrder, orderSpaceGroups, sectionOpen} from '../mods/sheet-side-plus/sessions.js';
import {loadView} from './view.mjs';

const pi = {agent:true, name:'Pi', key:'pi'};
const make = (id,branch='main') => ({id, name:'Demo',branch,tabs:[{id:'tab'+id,index:1,name:'1'}]});
const a = make('a'), b = make('b');
const pane = {tab:'taba',pane:'p',cwd:'/dev/demo-work',title:'● | π | demo-work',program:pi};
const agent = {program:pi,title:pane.title};

test('Pi names, directory-only titles, and explicit labels behave consistently',()=>{
  const name = (override,terminal) => tasks.taskLabel(a,a.tabs[0],pane,{...agent,...override},terminal);
  assert.equal(name({}),'Pi · 1');
  for(const status of ['!','@','?','✗','↻','●','✓','○']) {
    assert.equal(name({title:status+' | π | 校验表单'}),'校验表单');
  }
  assert.equal(name({}, {labels:{task:'商品详情页\nextra'}}),'商品详情页');
  assert.equal(name({}, {name:'Review changes'}),'Review changes');
  assert.equal(name({pane_name:'手工指定',title:'π | 其它标题'}),'手工指定');
  assert.equal(tasks.taskLabel(a,{...a.tabs[0],named:true,name:'Tab name'},pane,agent),'Tab name');
  assert.equal(tasks.taskLabel(make('a','feature/header'),a.tabs[0],pane,agent),'feature/header · 1');
});

test('workspace hints never invent numbers for identical projects',()=>{
  const hints = tasks.spaceHints([b,a,{...make('c'),name:'Other'}]);
  assert.equal(hints.size,0);
  assert.equal(tasks.spaceHints([a,b]).size,0);
  assert.equal(tasks.spaceHints([a,make('b','feature')]).get('b'),'feature');
  const named = (id,name)=>({...make(id),tabs:[{id,name,named:true}]});
  assert.equal(tasks.spaceHints([named('a','Login'),named('b','Docs')]).get('a'),'Login');
  assert.equal(tasks.spaceHints([named('a','#1'),named('b','#2')]).size,0);
  const ps = [pane,{...pane,tab:'tabb',pane:'p2'}];
  const Picker=loadView('picker-plus',{...tasks,spaces:()=>[b,a],agents:()=>[],terminals:()=>[],shared:()=>[],panes:()=>ps});
  const picker=new Picker(); picker.filter='demo';
  assert.deepEqual(picker.rows().filter(r=>r.kind==='ctx').map(r=>r.pane).sort(),['p','p2']);
  assert.ok(picker.rows().every(r=>!r.hint));
});

const item = (address,state='idle',focused=false) => ({agent:{address,status:state,focused},state});
const group = (id,...members) => ({id:'space-'+id,spaceId:id,label:'Demo',members});
const keep = a=>a.focused || a.pinned;
const build = (...groups)=>sessionSections(groups,keep,false,false);

test('group by space ID, make a single idle session direct, and keep current visible',()=>{
  const groups=build(group('a',item('a1'),item('a2')),group('b',item('b1')),group('c',item('c1','idle',true)));
  assert.deepEqual(groups.map(g=>g.id),['space-c','status-idle']);
  assert.equal(groups[1].members.length,3);
  assert.deepEqual(groups[1].blocks.map(b=>[b.spaceId,b.kind]),[['a','project'],['b','single']]);
  assert.deepEqual(navigationOrder(groups,true,new Set(),new Set()),['c1','b1','a1','a2']);
  assert.deepEqual(navigationOrder(groups,true,new Set(),new Set(['project-a'])),['c1','a1','a2','b1']);
});

test('the sidebar has one Agents list and ignores the previous view preference',()=>{
  const labels=[],ids=[];
  function element() {
    const el=new Proxy({}, {get:(_,key)=>(...args)=>{
      if(key==='when' && args[0]) args[1](el);
      if(key==='child' && typeof args[0]==='string') labels.push(args[0]);
      if(key==='id') ids.push(args[0]);
      return el;
    }});
    return el;
  }
  const Side=loadView('sheet-side-plus',{
    div:element,h_flex:element,v_flex:element,icon:element,activeFilterPill:element,
    props:()=>({part:'agents'}),agents:()=>[{address:'pi',status:'blocked'}],
    AgentList:class {rows(){return [];}},ScrollHandle:{new:()=>({})},checking:()=>true,
    groupedBySpace:()=>true,localStorage:{getItem(){throw Error('unexpected view preference');}},
  });
  const view=new Side();
  view.init({},{});
  view.agentList({},false,{});
  assert.deepEqual(labels,['Agents']);
  assert.equal(ids.filter(id=>id==='sheet-agents').length,1);
  assert.ok(!ids.some(id=>id.startsWith('agents-mode-')));
});

test('one list shows waiting, done and working projects before idle siblings',()=>{
  const parent = {...item('helper-parent'),state:'blocked'};
  const groups=build(...orderSpaceGroups([
    group('work',item('working','working'),item('old1'),item('old2')),
    group('done',item('done','done')),group('wait',parent,item('old3')),
  ]));
  assert.deepEqual(groups.map(g=>g.id),['space-wait','space-done','space-work','status-idle']);
  assert.ok(groups.slice(0,3).every(g=>g.header===false && g.blocks[0].kind==='single'));
  assert.deepEqual(groups[3].blocks.map(b=>[b.spaceId,b.kind]),[['wait','single'],['work','project']]);
  const order=navigationOrder(groups,true,new Set(),new Set());
  assert.deepEqual(order,['helper-parent','done','working','old3','old1','old2']);
});

test('a folded project that shrinks to one task stays directly accessible',()=>{
  const folded=new Set(['space-a']);
  const groups=build(group('a',item('one','working'),item('two','working')),group('b',item('three','working')));
  assert.equal(groups[0].header,true);
  assert.equal(sectionOpen(groups[0],false,folded),false);
  assert.deepEqual(navigationOrder(groups,false,folded,new Set()),['three','one','two']);
  const next=build(group('a',item('one','working'),item('two')),group('b',item('three','working')));
  assert.equal(sectionOpen(next[0],false,folded),true);
  assert.deepEqual(navigationOrder(next,false,folded,new Set()),['one','three','two']);
});

test('a busy task stays visible through repeated rounds, then appears once in history',()=>{
  for(const state of ['working','blocked','done','idle','working','done']) {
    const groups=build(group('a',item('pi',state)));
    assert.equal(groups.length,1);
    assert.equal(groups[0].id,state==='idle' ? 'status-idle' : 'space-a');
    assert.deepEqual(navigationOrder(groups,false,new Set(),new Set()),['pi']);
  }
});

test('hover actions stop propagation and rename the intended pane without changing focus or pin state',()=>{
  // Exercise the real GPUI click handlers without touching a live Herdr pane.
  const src = readFileSync('mods/sheet-side-plus/agents.js','utf8')
    .replace(/^import .*$/gm,'').replace('export const groupedBySpace','const groupedBySpace')
    .replace('export class AgentList','return class AgentList');
  const clicks = new Map(), calls = [];
  function element() {
    let id;
    const el = new Proxy({}, {get:(_,key)=>(...args)=>{
      if (key==='id') id=args[0];
      if (key==='when' && args[0]) args[1](el);
      if (key==='on_click') clicks.set(id,args[0]);
      return el;
    }});
    return el;
  }
  const deps = {div:element,svg:element,h_flex:element,v_flex:element,statusBadge:element,
    navShortcutHint:()=>'',rowTint:()=>null,run:(...args)=>calls.push(args)};
  const AgentList=new Function(...Object.keys(deps),src)(...Object.values(deps));
  const ctx={hovered:'a',tails:{get:()=>''},togglePin:()=>calls.push('pin')};
  AgentList.prototype.row.call(ctx,{}, {...agent,address:'a',pane:'p7',since:1,status:'working'},
    {project:'Demo',label:'Pi · 2'},[],42,false,false,false);
  let stopped=false;
  clicks.get('name-a')({}, {stop_propagation(){stopped=true;}});
  assert.equal(stopped,true);
  assert.deepEqual(calls,[['pane.rename',{pane:'p7'}]]);
});

test('pinned, active-only and priority modes retain their independent groups',()=>{
  const pinned={id:'pinned',spaceId:null,members:[item('p')]};
  assert.equal(build(pinned)[0].id,'pinned');
  const priority=sessionSections([group('a',item('a1'),item('a2'))],keep,true,false);
  assert.equal(priority[0].id,'space-a');
  const active=sessionSections([group('a',item('a1','working'),item('a2')),group('b',item('b1','idle',true))],keep,false,true);
  assert.deepEqual(active.flatMap(g=>g.members.map(m=>m.agent.address)),['a1','b1']);
});
