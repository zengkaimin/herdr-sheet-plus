import {readFileSync} from 'node:fs';
// Load the actual view methods with injected host APIs. No OS commands are run.
export function loadView(mod, deps, file='main') {
  const src=readFileSync('mods/'+mod+'/'+file+'.js','utf8').replace(/^import .*$/gm,'').replace('export default class','return class');
  return new Function('View', ...Object.keys(deps),src)(class {},...Object.values(deps));
}
