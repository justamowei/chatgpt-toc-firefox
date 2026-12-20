import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
await mkdir('artifacts/dom-history',{recursive:true});
await build({entryPoints:['src/dom.ts'],outfile:'artifacts/dom-history/dom.mjs',bundle:true,platform:'node',format:'esm',define:{__REVISION__:"'test'",__FIXTURE__:'false'}});
const {DomAdapter}=await import('../artifacts/dom-history/dom.mjs');
globalThis.location={origin:'https://chatgpt.com',pathname:'/c/synthetic'};
// History imports now normalize IDs in IndexStore before reaching the adapter.
function fixture(prefix='') {
  const ids=Array.from({length:11},(_,i)=>prefix+'u'+i);
  const store={context:location.origin+location.pathname,epoch:1,hasHistoryOrder:true,
    entries:ids.map(id=>({id,stable:true})),segments:[{ordered:true,ids}],mounted:new Set(),
    canSeek:id=>ids.includes(id),seekOffset:(id,[anchor])=>ids.indexOf(id)-ids.indexOf(anchor)};
  const adapter=new DomAdapter(store,()=>{});
  const root={scrollHeight:20000,scrollTop:0,clientHeight:500,clientWidth:700,contains:()=>true};
  const node={isConnected:true,closest:()=>null,getBoundingClientRect:()=>({width:100,height:40,top:0,bottom:40})};
  adapter.scroller=()=>root;
  adapter.viewport=()=>({top:0,bottom:500});
  return {ids,store,adapter,root,node};
}
test('direction follows imported IDs and return witnesses',()=>{
  for(const prefix of ['','turn-key:user:','turn:user:','message:user:']){
    const {ids,store,adapter,node}=fixture(prefix);
    adapter.nodes=new Map([[ids[10],node]]);
    store.mounted.add(ids[10]);
    assert.equal(adapter.direction(ids[0]),'older');
    adapter.nodes=new Map([[ids[0],node]]);
    store.mounted=new Set([ids[0]]);
    adapter.setReturnWitness({id:'turn-key:assistant:a10',anchorId:ids[10]});
    assert.equal(adapter.direction('turn-key:assistant:a10'),'newer');
    assert.equal(adapter.mounted('a10'),false);
    assert.equal(adapter.direction(ids[10]),'newer');
  }
});
test('weighted lookup includes a long answer and discards estimates on epoch change',()=>{
  const {ids,store,adapter,root,node}=fixture();
  store.mounted.add(ids[0]);
  adapter.nodes.set(ids[0],node);
  adapter.setHistoryWeights(ids.map((_,i)=>i===2?100:10));
  const seek=()=>adapter.rankJump(root,ids[6],[{node,ids:[ids[0]]}],'newer');
  assert.equal(seek(),15000);
  store.epoch++;
  adapter.begin();
  assert.equal(seek(),20000*6/11);
});
