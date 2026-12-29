import test from 'node:test';
import assert from 'node:assert/strict';
import {loadView} from './view.mjs';
import {withFocusedSpace} from '../mods/sheet-side-plus/tasks.js';

test('hovering an inactive tab exposes an isolated close action and drag still moves the source tab',()=>{
  const calls=[],handlers=new Map();
  function element() {
    let id;
    const el=new Proxy({}, {get:(_,key)=>(...args)=>{
      if(key==='id') id=args[0];
      if(key==='when' && args[0]) args[1](el);
      if(key.startsWith('on_') && id) handlers.set([id,key,args.length===2?args[0]:''].join('/'),args.at(-1));
      return el;
    }});
    return el;
  }
  const tabs=[{id:'a',active:true},{id:'b'}];
  const space={id:'project',active:true,tabs};
  const noop=()=>{};
  const Tabs=loadView('sheet-tabs-plus',{
    div:element,svg:element,h_flex:element,Scrollbar:{horizontal:element},theme:()=>({}),
    spaces:()=>[space],panes:()=>[],terminals:()=>[],taskLabel:(_,tab)=>tab.id,
    focused:()=>({space:'project',tab:'a'}),withFocusedSpace,checking:()=>true,layout:noop,findNode:noop,SIDEBAR:{},window:noop,
    rememberWidth:noop,shared:noop,settings:()=>({zoom:1}),run:(...args)=>calls.push(args),
  });
  const view=new Tabs();
  Object.assign(view,{scroll:{scroll_to_item:noop},syncSidebar:noop,syncPanel:noop});
  let stops=0;
  const cx={notify:noop,stop_propagation:()=>stops++};
  const render=()=>{handlers.clear();view.render(cx);};
  render();
  assert.equal(handlers.has('close-b/on_click/'),false);
  handlers.get('tab-b/on_hover/')(true,cx);
  render();
  handlers.get('close-b/on_mouse_down/left')({},cx);
  handlers.get('close-b/on_mouse_up/left')({},cx);
  handlers.get('close-b/on_click/')({},cx);
  assert.equal(stops,3);
  assert.deepEqual(calls,[['tab.close',{id:'b'}]]);
  handlers.get('tab-a/on_mouse_down/left')({},cx);
  render();
  assert.equal(handlers.has('close-b/on_click/'),false);
  handlers.get('tab-b/on_mouse_up/left')({},cx);
  assert.deepEqual(calls.slice(1),[['tab.move',{id:'a',index:2}]]);
  // Herdr keeps the visible tab but drops the active flag when its previous machine is removed.
  space.active=false;
  render();
  handlers.get('tab-b/on_mouse_down/left')({},cx);
  handlers.get('tab-b/on_mouse_up/left')({},cx);
  assert.deepEqual(calls.at(-1),['tab.select',{id:'b'}]);
});

test('Picker tracks a pane across reordering and never redirects Enter when the pane disappears',()=>{
  const calls=[];
  const Picker=loadView('picker-plus',{run:(...args)=>calls.push(args)});
  const picker=new Picker(); picker.close=()=>{};
  const rows=['left','right'].map(pane=>({kind:'ctx',pane,ctx:{id:'one-tab'}}));
  picker.select(rows,1);
  picker.go(picker.selection([...rows].reverse()));
  assert.equal(picker.at,0);
  picker.go(picker.selection([rows[0],{kind:'new'}]));
  assert.deepEqual(calls,[['pane.focus',{pane:'right'}]]);
  assert.equal(picker.selection([]),undefined);
  picker.select(rows,0);
  assert.equal(picker.selection(rows).pane,'left');
});
