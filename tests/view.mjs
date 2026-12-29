import {readFileSync} from 'node:fs';
// Load the actual view methods with injected host APIs. No OS commands are run.
export function loadView(mod, deps, file='main') {
  const src=readFileSync('mods/'+mod+'/'+file+'.js','utf8').replace(/^import .*$/gm,'').replace('export default class','return class');
  return new Function('View', ...Object.keys(deps),src)(class {},...Object.values(deps));
}

// Exercise named exports from a sandboxed mod with synthetic Herdr APIs.
export function loadParts(path, deps, names) {
  const src=readFileSync('mods/'+path+'.js','utf8').replace(/^import .*$/gm,'').replace(/^export /gm,'');
  return new Function(...Object.keys(deps),src+'\nreturn {'+names.join(',')+'}')( ...Object.values(deps));
}

export function elements() {
  const labels=[],events=new Map(),tips=[];
  const element=()=>{
    let id;
    const node=new Proxy({}, {get:(_,key)=>(...args)=>{
      if (key==='when' && args[0]) args[1](node);
      if (key==='id') id=args[0];
      if (key==='child' && typeof args[0]==='string') labels.push(args[0]);
      if (key==='tooltip') tips.push(args[0]);
      if (key.startsWith('on_')) events.set(id+'/'+key,args.at(-1));
      return node;
    }});
    return node;
  };
  return {labels,events,tips,div:element,h_flex:element,v_flex:element,svg:element,projectMark:element,
    theme:()=>({}),readable:()=>'',Input:{new:element}};
}
