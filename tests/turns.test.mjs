import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const {outputFiles} = await build({entryPoints:['src/turns.ts'],write:false,bundle:true,format:'esm',platform:'node'});
const {readTurns} = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

test('layout scans stop at the first visible answer text while return witnesses read the full version', () => {
  let visited = 0;
  const node = {
    nodeType:1, isConnected:false, closest:selector=>selector==='[data-message-id]' ? node : null,
    getAttribute:key=>({'data-message-id':'a12','data-message-author-role':'assistant'})[key],
    hasAttribute:()=>false, matches:()=>false,
    childNodes:{ *[Symbol.iterator]() {
      yield {nodeType:3,nodeValue:'   '};
      yield {nodeType:1,matches:()=>true};
      yield {nodeType:3,nodeValue:'Visible'};
      visited++;
      yield {nodeType:3,nodeValue:' body'};
    }}
  };
  const roots = [{querySelectorAll:()=>[node]}];
  globalThis.document = {querySelectorAll:()=>[]};
  const layout = readTurns(roots,'layout');
  assert.equal(layout[0].stableId,'a12');
  assert.equal(visited,0);
  assert.equal(readTurns(roots)[0].text,'Visible body');
  assert.equal(visited,1);
  node.childNodes = [{nodeType:3,nodeValue:'  '},{nodeType:1,matches:()=>true}];
  assert.deepEqual(readTurns(roots,'layout'),[]);
});
