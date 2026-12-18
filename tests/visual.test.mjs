import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,mkdtempSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir,homedir} from 'node:os';
import {join} from 'node:path';
import {loadView} from './view.mjs';
const moduleText=readFileSync('mods/sheet-side-plus/marks.js','utf8').replace(/^import .*$/gm,'');
const {readable,contrastRatio,EMOJI}=await import('data:text/javascript;base64,'+Buffer.from(moduleText).toString('base64'));
for(const mode of ['light','dark']) {
  const path=join(homedir(),'.config/herdr-app/themes/flexoki-'+mode+'.json');
  test('Flexoki '+mode+' small labels and counts',{skip:!existsSync(path)},()=>{
    const t=JSON.parse(readFileSync(path)).colors;
    for(const [ink,bg] of [['dim','chrome'],['muted','chrome'],['working','selected'],['done','selected'],['accent','selected']]) {
      const result=readable(t[ink],t[bg],t.foreground);
      assert.ok(contrastRatio(result,t[bg])>=4.5,ink+' on '+bg);
    }
  });
}
test('project initials preserve emoji sequences',()=>{
  for (const emoji of ['👩🏽‍💻','🇨🇳','🖥️']) assert.equal(EMOJI.exec(emoji+' Project')[0],emoji);
});
test('an explicit cross-space Changes jump overrides a saved drawer choice',()=>{
  const Tabs=loadView('sheet-tabs-plus',{shared:()=>({space:'B',at:Date.now()}),setShared(){}, localStorage:{getItem:()=>'{"B":"files"}'}});
  const tabs=new Tabs();tabs.space='A';const actual=[];tabs.showPanel=x=>actual.push(x);
  tabs.syncPanel({id:'B'},{hidden:false},{active:'changes'},['files','changes'],{});
  assert.equal(tabs.space,'B');assert.deepEqual(actual,[]);
});
test('normalizes transparent PNG margins without modifying the source',{skip:spawnSync('ffmpeg',['-version']).status!==0},async t=>{
  const dir=mkdtempSync('/tmp/sheet-icon-'); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const src=dir+'/input.png',dest=dir+'/tile.png';
  assert.equal(spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=40x24,format=rgba,pad=100:100:30:38:color=black@0','-frames:v','1',src]).status,0);
  const bytes=readFileSync(src);
  const js=readFileSync('mods/sheet-side-plus/icons.js','utf8').replace(/^import .*$/gm,'').replaceAll('export ','');
  const normalize=new Function('exec','writeFile','unlink',js+';return normalizePng;');
  const fs=await import('node:fs/promises');
  assert.equal(await normalize((bin,args)=>{const r=spawnSync(bin,args,{encoding:'utf8'});return {...r,code:r.status}},fs.writeFile,fs.unlink)(bytes,dest),true);
  assert.deepEqual(readFileSync(src),bytes);assert.equal(readFileSync(dest).readUInt32BE(16),96);
});
