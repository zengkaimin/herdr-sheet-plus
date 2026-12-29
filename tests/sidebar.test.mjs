import test from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import * as tasks from '../mods/sheet-side-plus/tasks.js';
import {sessionSections, navigationOrder, orderSpaceGroups, sectionOpen, blockKey} from '../mods/sheet-side-plus/sessions.js';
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
  const Picker=loadView('picker-plus',{...tasks,focused:()=>null,machines:()=>[],spaces:()=>[b,a],agents:()=>[],terminals:()=>[],shared:()=>[],panes:()=>ps});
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
    ...tasks,spaces:()=>[{id:'a'}],machines:()=>[],props:()=>({part:'agents'}),agents:()=>[{address:'pi',space:'a',status:'blocked'}],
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

// Exercise the actual view callbacks with no access to live terminals.
function nameFixture(pane_name=null, label=pane_name || 'Pi · 2', host={}) {
  const src=readFileSync('mods/sheet-side-plus/agents.js','utf8')
    .replace(/^import .*$/gm,'').replace('export const groupedBySpace','const groupedBySpace')
    .replace('export class AgentList','return class AgentList');
  const live=[{...agent,address:'a',pane:'p7',pane_name,since:1,status:'idle',space:'s',space_name:'Demo'}];
  const events=new Map(), calls=[], texts=[], inputs=[];
  let stopped=0;
  const cx={stop_propagation(){stopped++;},notify(){},focus_handle:()=>({})};
  function element() {
    let id;
    const el=new Proxy({}, {get:(_,key)=>(...args)=>{
      if(key==='id') id=args[0];
      if(key==='child' && typeof args[0]==='string') texts.push(args[0]);
      if(key==='when' && args[0]) args[1](el);
      if(key.startsWith('on_')) events.set(id+'/'+key,args.at(-1));
      return el;
    }});
    return el;
  }
  const InputState={new({value,placeholder}){
    const input={text:value,placeholder,value(){return this.text;},set_selected_range(r){this.range=r;},
      on(k,f){this[k==='blur'?'lost':k]=f;},focus(){this.focused=true;},blur(){this.focused=false;this.lost?.({},cx);},release(){this.released=true;}};
    inputs.push(input);
    return input;
  }};
  const deps={div:element,svg:element,h_flex:element,v_flex:element,statusBadge:element,
    InputState,Input:{new:element},projectMark:element,tailPreviewLine:element,readable:x=>x,agents:()=>live,
    ...tasks,sessionSections,navigationOrder,orderSpaceGroups,sectionOpen,blockKey,
    localStorage:{getItem:()=>null},AgentTailCache:class {get(){return ''; }sync(){}},
    terminals:()=>[],machines:()=>[],panes:()=>[],spaces:()=>[],layoutOptions:()=>({}),focused:()=>null,
    shared:()=> 'grouped',activeOnlyOn:()=>false,setAgentOrder:()=>{},spaceGroupMark:()=>null,groupDivider:element,
    navShortcutHint:()=>'',rowTint:()=>null,run:(...args)=>calls.push(args),...host};
  const AgentList=new Function(...Object.keys(deps),src)(...Object.values(deps));
  const list=new AgentList(cx,false);
  const draw=(single=true)=>{
    events.clear();texts.length=0;
    list.hovered='a';
    list.row({},live[0],{project:'Demo',label},[],42,false,false,false,false,0,single);
  };
  const click=()=>events.get('name-a/on_click')({},cx);
  draw();click();
  assert.equal(stopped,1);
  assert.deepEqual(calls,[],'the pencil must not open a prompt or switch panes');
  draw();
  return {events,calls,texts,inputs,live,cx,list,draw,click};
}

test('a blocked offline helper cannot promote its local parent or open an obsolete peek',()=>{
  const machine={name:'mini',layout:'ready'};
  const {list,inputs,events,live,cx}=nameFixture(null,'Parent',{
    machines:()=>[machine],
    terminals:()=>[{address:'mini/t2',parent:'a',state:'live',status:'blocked',program:{name:'Agent'}}],
  });
  inputs[0].lost({},cx);
  live[0].status='working';
  const key='helper-a-mini/t2/on_click';
  events.clear();list.rows({},false,cx);
  assert.ok(events.has(key));
  machine.layout='unavailable';
  events.clear();list.rows({},false,cx);
  assert.ok(!events.has(key));
});

test('pencil edits below the project and submits the exact pane name once',()=>{
  const {events,calls,texts,inputs:[input],cx}=nameFixture();
  assert.ok(texts.includes('Demo'));
  assert.ok(!events.has('agent-a/on_click'));
  assert.equal(input.text,'Pi · 2');assert.ok(input.focused);
  input.text='  地图定位 🗺️  ';input.submit({},cx);input.submit({},cx);
  assert.deepEqual(calls,[['pane.rename',{pane:'p7',name:'地图定位 🗺️'}]]);
  assert.ok(!input.focused && input.released);
});

test('a displayed title stays automatic until the user actually edits it',()=>{
  for (const label of ['Pi · 2','地图定位 🗺️','feature/maps · 3']) {
    const {calls,inputs:[input],cx}=nameFixture(null,label);
    assert.equal(input.text,label);
    assert.deepEqual(input.range,{start:label.length,end:label.length});
    input.submit({},cx);
    assert.deepEqual(calls,[]);
  }
});

test('typing appends to the existing task name without replacing it',()=>{
  const original='地图定位 🌍';
  const {calls,inputs:[input],cx}=nameFixture(original);
  const {start,end}=input.range;
  input.text=input.text.slice(0,start)+'排查'+input.text.slice(end);
  input.submit({},cx);
  assert.deepEqual(calls,[['pane.rename',{pane:'p7',name:original+'排查'}]]);
});

test('preserve the existing override and allow clearing it in grouped rows',()=>{
  const name='处理 🌱';
  const {calls,inputs:[input],cx,draw}=nameFixture(name);
  draw(false);
  assert.equal(input.text,name);assert.deepEqual(input.range,{start:name.length,end:name.length});
  input.text='  ';input.submit({},cx);
  assert.deepEqual(calls,[['pane.rename',{pane:'p7',name:''}]]);
});

test('Escape, an outside click and blur all discard the draft',()=>{
  for(const event of ['on_key_down','on_mouse_down_out','blur']) {
    const {events,calls,inputs:[input],list,cx}=nameFixture('Original');
    input.text='Draft';
    if(event==='blur') input.lost({},cx);
    else events.get('task-name-a/'+event)({key:'escape'},cx);
    assert.ok(!list.edit);assert.ok(input.released);
    input.submit({},cx);
    assert.deepEqual(calls,[]);
  }
});

test('editing an older session preserves its position across status changes and closes on removal',()=>{
  const {list,inputs:[input],cx,live,calls}=nameFixture();
  input.lost({},cx);
  list.idleOpen=true;
  live.push({...live[0],space:'other',pane:'p8',address:'b',status:'working'});
  list.rows({},false,cx);
  list.beginName(live[0],cx);
  const edit=list.edit;
  edit.input.text='work in progress';
  list.rows({},false,cx);
  const index=list.editAt;
  assert.ok(index>0);
  live[0].status='blocked';live[1].status='idle';
  list.rows({},false,cx);
  assert.equal(list.editAt,index);assert.equal(list.edit.input.text,'work in progress');
  live.shift();list.rows({},false,{...cx,notify:()=>assert.fail('must not notify in render')});
  assert.equal(list.edit,null);assert.ok(edit.input.released);
  assert.deepEqual(calls,[]);
});

test('stale input cannot rename a replaced pane or overwrite a newer name',()=>{
  for(const change of [{address:'another'},{pane:'p8'},{pane_name:'Changed elsewhere'}]) {
    const {calls,inputs:[input],live,cx}=nameFixture('Original');
    Object.assign(live[0],change);input.text='Draft';input.submit({},cx);
    assert.deepEqual(calls,[]);
  }
});

test('pinned, active-only and priority modes retain their independent groups',()=>{
  const pinned={id:'pinned',spaceId:null,members:[item('p')]};
  assert.equal(build(pinned)[0].id,'pinned');
  const priority=sessionSections([group('a',item('a1'),item('a2'))],keep,true,false);
  assert.equal(priority[0].id,'space-a');
  const active=sessionSections([group('a',item('a1','working'),item('a2')),group('b',item('b1','idle',true))],keep,false,true);
  assert.deepEqual(active.flatMap(g=>g.members.map(m=>m.agent.address)),['a1','b1']);
});
