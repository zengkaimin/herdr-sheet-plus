import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as tasks from '../mods/sheet-side-plus/tasks.js';
import {mergeSpaces, resolveSpace} from '../mods/git-sweep/targets.js';
import {loadView} from './view.mjs';

const pi = {key:'pi',name:'Pi',agent:true};
const tab = {id:'t',name:'1',index:1,panes:2};
const space = {name:'Demo',id:'a',tabs:[tab]};
const panes = [1,2].map(i => ({pane:'p'+i, terminal:'t'+i, tab:'t',program:pi,branch:'feat/ui', title:'π - Demo'}));
const agents = panes.map((p,i) => ({...p, address:p.terminal, status:'done', title:i?'pi - 修复登录问题':'π - Demo'}));
test('task identity keeps meaningful text and explicit names',()=>{
  for(const [title,want] of [['π - Demo',''],['● | π | Demo',''],['pi - 修复登录问题','修复登录问题'],['Pi - 设计商品页','设计商品页'],['修复图标 | Demo','修复图标'],['pi --resume abc',''],['~/work','']]) assert.equal(tasks.taskTitle(title,'Demo',pi),want);
  assert.equal(tasks.taskLabel(space,tab,panes[1],agents[1]),'修复登录问题');
  assert.equal(tasks.taskLabel(space,tab,{...panes[0],name:'review'},agents[0]),'review');
  assert.notEqual(...panes.map(p=>tasks.taskLabel(space,tab,p)));
});
test('picker filters multiple fields, goes to exact pane and never creates a tab on miss',()=>{
  const calls=[];
  const Picker = loadView('picker-plus',{...tasks,focused:()=>null,machines:()=>[],panes:()=>panes, agents:()=>agents, spaces:()=>[space], terminals:()=>[],shared:()=>[],run:(...a)=>calls.push(a)});
  const picker = new Picker(); picker.close=()=>{}; picker.machines=[];
  picker.filter='Demo 登录 feat/UI'; const rows=picker.rows(); assert.equal(rows.length,2);picker.go(rows[1]);
  assert.deepEqual(calls,[['pane.focus',{pane:'p2'}]]);
  picker.filter='not-found';assert.deepEqual(picker.rows(),[]);picker.go(picker.rows()[0]);assert.equal(calls.length,1);
});
test('navigation cycles, skips current and removes dead history',()=>{
  assert.equal(tasks.nextAgent(agents,'done','t2').address,'t1');assert.equal(tasks.nextAgent(agents,'blocked','t2'),undefined);
  assert.deepEqual(tasks.remember(['closed','p2','p1'],'p1',new Set(['p1','p2'])),['p1','p2']);
  const keys=Object.values(JSON.parse(readFileSync('keys.json')))[0];assert.equal(new Set(Object.values(keys).filter(k=>typeof k==='string')).size,9);
});
test('same checkout uses current or recent space and keeps different worktrees separate',()=>{
  const repos=mergeSpaces([{key:'root',spaceId:'a'},{key:'root',spaceId:'b'},{key:'other',spaceId:'c'}]);
  assert.deepEqual(repos.map(r=>r.spaceIds),[['a','b'],['c']]);const b={id:'b',tabs:[{id:'t2'}]};
  assert.equal(resolveSpace(repos[0],[space,{...b,active:true}],panes,['p1']).id,'b');
  assert.equal(resolveSpace(repos[0],[space,b],[{pane:'p3',tab:'t2'}],['p3']).id,'b');
});
