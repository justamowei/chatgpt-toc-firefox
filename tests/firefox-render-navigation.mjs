import assert from 'node:assert/strict';
import { By } from 'selenium-webdriver';
import { fixtureSession } from './firefox-session.mjs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const count = 132, pageSize = 12;
const messages = Array.from({length: count}, (_, i) => [
  {id: 'u'+i, author: {role: 'user'}, content: {content_type:'text', parts:['Prompt '+i]}},
  {id: 'a'+i, author: {role: 'assistant'}, content: {content_type:'text', parts:['Answer '+i]}}
]).flat();

// The API knows all IDs. The renderer has its own independently paged list,
// unequal heights, delayed scroll compensation and only two mounted turns.
function conversation(mode, conversationId) {
  const root = document.querySelector('main'), track = root.firstElementChild;
  const heights = Array.from({length:132}, (_, i) => i === 58 ? 32000 : 680 + (i * 773 % 2900));
  if (mode === 'near') heights[59] = 160;
  const y = [0];
  for (const h of heights) y.push(y.at(-1) + h);
  let first = ['model','plain','cancel','head','pinned','late','range','answers','separate','solo'].includes(mode) ? 120 : 0;
  if (mode==='batch') first = 127;
  let pending = false, deferred = false;
  const props = {conversationId, entries: [], turnListApi: {
    getEntryGeometry(key) {
      const i = Number(key.slice(1));
      if (i < first) throw Error('unloaded row');
      return {startPx: y[i] - y[first]};
    },
  }};
  if (mode === 'range' || mode === 'near') delete props.turnListApi;
  if (['model','cancel','head','range','near','batch'].includes(mode)) {
    const tree = {child:{memoizedProps:props}, stateNode:{}};
    tree.stateNode.current = tree;
    root.__reactFiber$fixture = {return:tree};
  }
  function layout() {
    track.style.height = (y[132]-y[first])+'px';
    props.entries = Array.from({length:132-first}, (_, j) => ({
      turnKey:'u'+(first+j), turn:{messageIds:['u'+(first+j),'a'+(first+j)]}
    }));
  }
  function mount() {
    const start = Math.min(mode === 'solo' ? 131 : 130, Math.max(first, y.findLastIndex(v=>v<=root.scrollTop+y[first]+1)));
    track.replaceChildren();
    for (const i of mode === 'solo' ? [start] : [start,start+1]) {
      const row = document.createElement('section');
      row.dataset.turnKey='u'+i;
      row.style.cssText = 'position:absolute;width:100%;top:'+(y[i]-y[first])+'px;height:'+heights[i]+'px';
      row.innerHTML = '<div data-conversation-role="user" data-user-message-bubble style="height:60px">Prompt '+i+
        '</div><div data-conversation-role="assistant" style="height:calc(100% - 60px)">Answer '+i+'</div>';
      track.append(row);
      if (mode === 'answers' && window.trace && i !== window.goal) row.firstElementChild.remove();
      if (mode === 'separate') {
        row.style.height = '60px';
        const answer = row.lastElementChild;
        answer.dataset.messageId = 'a'+i;
        answer.style.cssText = 'position:absolute;width:100%;top:'+(y[i]-y[first]+60)+'px;height:'+(heights[i]-60)+'px';
        track.append(answer);
      }
    }
    if (mode === 'shell' && !track.querySelector('[data-turn-key="u63"]')) {
      const stub = document.createElement('section');
      stub.dataset.turnKey = 'u63';
      stub.style.cssText = 'position:absolute;top:'+y[63]+'px;height:1px;width:100%';
      track.append(stub);
    }
    if (window.trace) {
      trace.push({start, first, top:root.scrollTop});
      if (window.hit == null && Math.abs(root.scrollTop - (y[window.goal]-y[first])) < 3 &&
          track.querySelector('[data-turn-key="u'+window.goal+'"] [data-user-message-bubble]')) window.hit = Math.round(performance.now()-window.started);
    }
  }
  layout();
  root.scrollTop = mode === 'near' ? y[60] + 100 : root.scrollHeight;
  mount();
  root.addEventListener('scroll', ()=>{
    // The delayed mount may still be in flight when the old 900ms probe
    // gives up. A second scroll then replaces that pending viewport.
    if (mode === 'deferred' && window.trace && !deferred) {
      deferred = true;
      setTimeout(mount, 1150);
      return;
    }
    mount();
    if (root.scrollTop > 2 || pending || !first) return;
    pending = true;
    setTimeout(async ()=>{
      const old = first;
      let size = 12;
      if (mode==='batch') {
        const route = '/backend-api/conversations/'+conversationId;
        const query = old===127 ? '?before=abc%2Bdef%3D&num_turns=10' : '?num_turns=10&before=abc%2Bdef%3D';
        const check = await Promise.all([route+'?num_turns=10',route+'0'+query].map(u=>fetch(u).then(r=>r.json())));
        const data = await fetch(route+query,{headers:{Authorization:'Bearer fixture-native'}}).then(r=>r.json());
        (window.batches ??= []).push([data.turns,data.cursor,...check.map(d=>d.turns)]);
        size = Math.floor(data.turns/2);
      }
      first = Math.max(0,first-size);
      layout();
      // Retain the old IDs while the site corrects its own scroll anchor.
      if (mode === 'late') {
        mount();
        setTimeout(()=>{root.scrollTop=1245; pending=false;},160);
        return;
      }
      if (mode !== 'pinned') root.scrollTop = y[old]-y[first];
      pending = false;
      mount();
    }, mode === 'cancel' ? 650 : 110);
  });
  document.addEventListener('click', event=>{
    const choice = event.composedPath().find(el=>el.dataset?.entryId);
    if (!choice) return;
    window.trace=[]; window.hit=null;
    window.goal=Number(choice.dataset.entryId.split(':u').at(-1));
    window.started=performance.now();
  },true);
}

const live = process.env.TOC_MODE === 'live';
let historyRequests = 0, denyHistory = false;
const session = await fixtureSession(live ? 'artifacts/firefox-live-test' : 'artifacts/firefox-render-navigation', {
  liveTitle: live ? '合成長對話' : undefined,
  batch: live || process.env.TOC_MODE==='batch',
  handleRequest(req,res) {
    const url = new URL(req.url,'http://localhost');
    res.setHeader('Content-Type','application/json');
    if (url.pathname.startsWith('/c/')) {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end('<!doctype html><main style="height:600px;overflow:auto;overflow-anchor:none"><div style="position:relative"></div></main>'+
        '<script>('+conversation+')('+JSON.stringify(url.searchParams.get('mode'))+','+JSON.stringify(url.pathname.slice(3))+')</script>');
    } else if (url.pathname === '/api/auth/session') {
      historyRequests++;
      if (denyHistory) { res.writeHead(403); res.end('{}'); return true; }
      res.end(JSON.stringify({accessToken:'synthetic'}));
    }
    else if (url.pathname.startsWith('/backend-api/conversations/')) {
      if (process.env.TOC_MODE==='batch' && req.headers.authorization!=='Bearer synthetic') {
        if (url.searchParams.get('num_turns')==='100' && req.headers.authorization!=='Bearer fixture-native')
          throw new Error('same-origin page authorization was lost');
        res.end(JSON.stringify({turns:Number(url.searchParams.get('num_turns')),cursor:url.searchParams.get('before')}));
        return true;
      }
      const end = Number(url.searchParams.get('before') || count), start = Math.max(0,end-pageSize);
      res.end(JSON.stringify({conversation_id:url.pathname.split('/').at(-1),current_node:'a131',
        messages:messages.slice(2*start,2*end),page_info:{has_previous_page:start>0,start_cursor:String(start)}}));
    } else res.end('{}');
    return true;
  }
});
const {driver,optionsUrl,close} = session;
const ui = code=>driver.executeScript("const h=document.getElementById('chatgpt-toc-root'),s=h?.shadowRoot;"+code);
const wait = (fn,ms=5000)=>driver.wait(fn,ms,undefined,40);
async function click(selector) {
  const shadow = await (await driver.findElement(By.id('chatgpt-toc-root'))).getShadowRoot();
  await (await shadow.findElement(By.css(selector))).click();
}
const failures = [];
try {
  await driver.get(optionsUrl);
  await wait(()=>ui("return browser.scripting.getRegisteredContentScripts({ids:['chatgpt-toc']}).then(v=>v.length===1)"));
  if (live) {
    const reports = async () => (await readdir(session.artifacts)).filter(f=>/^chatgpt-toc-live-.*\.json$/.test(f));
    const previous = await reports();
    async function nextReport() {
      const file = await wait(async ()=>(await reports()).find(f=>!previous.includes(f)),25000).catch(async error=>{
        console.error('history requests',historyRequests,await ui("return [document.title,s.querySelector('#toc-status').textContent,s.querySelector('#toc-live-test').textContent]"));
        throw error;
      });
      previous.push(file);
      // Firefox creates an empty destination while the .part is being written.
      return wait(async () => {
        const contents = await readFile(join(session.artifacts,file),'utf8');
        return contents.trimEnd().endsWith('}') && contents;
      });
    }
    let serial = 3;
    async function open(mode) {
      const url = session.url.replace('synthetic','00000000-0000-4000-8000-00000000123'+serial++);
      await driver.get(url+'?mode='+mode);
      await wait(()=>ui('return !!s'));
      await ui("const b=s.querySelector('.toggle'); if(b.getAttribute('aria-expanded')!=='true')b.click()");
      await wait(()=>ui("return s.querySelectorAll('#toc-list [data-entry-id]').length===2"));
      assert.ok(await ui("return !!s.querySelector('#toc-live-test')"), 'missing live test button');
    }
    await open('cancel');
    await ui("document.title='其他合成長對話'");
    await click('#toc-live-test');
    await ui("document.title='合成長對話 - ChatGPT'; s.querySelector('#toc-live-test').click()");
    await driver.sleep(160);
    assert.equal(historyRequests,0,'wrong title and scripted clicks must not fetch history');
    await click('#toc-live-test');
    await wait(()=>ui("return document.querySelector('main').scrollTop===0")).catch(async error=>{
      console.error('history requests',historyRequests,await ui("s.querySelector('#toc-diagnose').click(); return [document.title,s.querySelector('#toc-status').textContent,s.querySelector('#toc-diagnosis').textContent]"));
      throw error;
    });
    await click('#toc-stop');
    await driver.sleep(850);
    assert.equal(await ui("return h.dataset.navigation"),'cancelled');
    assert.deepEqual(await reports(),previous);
    await open('cancel');
    await ui("document.title='合成長對話'");
    await click('#toc-live-test');
    await wait(()=>ui("return document.querySelector('main').scrollTop===0"));
    await ui("history.pushState({},'',location.pathname.slice(0,-1)+'9');window.dispatchEvent(new PopStateEvent('popstate'))");
    await driver.sleep(850);
    assert.deepEqual(await reports(),previous);
    assert.equal(await ui("return !!document.querySelector('[data-toc-located]')"),false);
    await open('cancel');
    denyHistory = true;
    const original = await ui("document.title='合成長對話';return document.querySelector('main').scrollTop");
    await click('#toc-live-test');
    const deniedReport = JSON.parse(await nextReport());
    assert.equal(deniedReport.history.state,'access-denied');
    assert.deepEqual(deniedReport.jumps,[]);
    assert.equal(await ui("return document.querySelector('main').scrollTop"),original);
    denyHistory = false;
    await open('model');
    await ui("document.title='ChatGPT – 合成長對話'");
    await click('#toc-live-test');
    const text = await nextReport();
    assert.doesNotMatch(text,/合成長對話|(?:Prompt|Answer) \d+|turn-key|"[ua]\d+"|synthetic|00000000-|http:|127\.0\.0\.1/);
    const report = JSON.parse(text);
    assert.equal(report.history.requestedTurns,100);
    assert.equal(report.jumps[0].renderer.batch,'active');
    assert.equal(report.history.count,count);
    assert.equal(report.history.pages,11);
    assert.deepEqual(report.jumps.map(j=>j.target),[66,132,1,132]);
    for (const jump of report.jumps) {
      assert.equal(jump.verified,true);
      assert.ok(jump.renderer.stableMs>=jump.renderer.firstAlignmentMs);
      assert.ok(jump.trace.length>=jump.steps);
    }
    assert.ok(report.jumps[0].trace.some(s=>s.method==='history-page'));
    assert.deepEqual(report.jumps[0].trace.map(s=>s.visible).filter((n,i,a)=>n && n!==a[i-1]),[121,109,97,85,73,66]);
    assert.equal(await ui("return document.querySelector('[data-toc-located]')?.dataset.tocLocated"),'turn-key:user:u131');
    console.log('PASS scoped self-test, cancellation, local download and privacy',report.jumps.map(j=>[j.target,j.steps,j.renderer.stableMs]));
  }
  for (const [index,mode] of ['model','shell','plain','skew','head','cancel','range','pinned','late','near','answers','separate','deferred','solo','batch'].entries()) {
    if (mode==='batch' && process.env.TOC_MODE!=='batch') continue;
    if (process.env.TOC_MODE && process.env.TOC_MODE !== mode) continue;
    const id = '00000000-0000-4000-8000-'+String(index).padStart(12,'0');
    await driver.get(session.url.replace('synthetic',id)+'?mode='+mode);
    await wait(()=>ui('return !!s'));
    assert.equal(await ui("return !!s.querySelector('#toc-live-test')"),false);
    await ui("const b=s.querySelector('.toggle'); if(b.getAttribute('aria-expanded')!=='true')b.click()");
    await wait(async ()=>await ui("return s.querySelectorAll('#toc-list [data-entry-id]').length")===(mode==='solo'?1:2));
    const original = await ui("return document.querySelector('main').scrollTop");
    await click('#toc-complete');
    await wait(()=>ui("return s.querySelectorAll('#toc-list [data-entry-id]').length===132"));
    assert.equal(await ui("return document.querySelector('main').scrollTop"),original);
    if (mode==='answers') {
      await ui("for (const el of document.querySelectorAll('main [data-user-message-bubble]')) el.remove()");
      await wait(()=>ui("return s.querySelector('#toc-scope').textContent.includes('掛載 0 則')"));
    }
    const goal = ['head','pinned','late'].includes(mode) ? 0 : mode === 'near' ? 59 : 63;
    await click('#toc-list [data-entry-id="turn-key:user:u'+goal+'"]');
    if (mode === 'cancel') {
      await wait(()=>ui("return !!window.trace?.length"));
      await click('#toc-stop');
      await driver.sleep(850);
      assert.equal(await ui("return h.dataset.navigation"),'cancelled');
      assert.equal(await ui("return !!document.querySelector('[data-toc-located]')"),false);
      assert.equal(await ui('return window.trace.at(-1).first'),108);
      console.log('PASS cancel while previous batch in flight');
      continue;
    }
    try {
      await wait(()=>ui("return h.dataset.navigation!=='loading'"),12000).catch(()=>{});
      const state = await ui(`s.querySelector('#toc-diagnose').click();
        const d=JSON.parse(s.querySelector('#toc-diagnosis').textContent).navigation;
        return {nav:h.dataset.navigation,highlight:document.querySelector('[data-toc-located]')?.dataset.tocLocated,
          hit:window.hit,ms:Math.round(performance.now()-window.started),steps:d.load.steps,
          trace:window.trace.map(t=>t.start),renderer:d.renderer,methods:d.timings.map(t=>t.method)}`);
      console.log(mode, JSON.stringify(state));
      assert.equal(state.nav,'located');
      assert.equal(state.highlight,'turn-key:user:u'+goal);
      assert.ok(state.hit !== null);
      assert.ok(Number.isFinite(state.renderer.firstAlignmentMs) && state.renderer.firstAlignmentMs >= 0);
      assert.ok(state.renderer.stableMs >= state.renderer.firstAlignmentMs);
      if (mode==='shell') assert.deepEqual(state.trace,[63]);
      if (mode==='near') assert.ok(state.trace.every(i=>i===59), 'do not cross into the long answer before the target');
      if (mode==='model') assert.deepEqual(state.trace.filter((n,i,a)=>!i || a[i-1]!==n),[120,108,96,84,72,63]);
      if (['plain','range','answers','separate'].includes(mode)) assert.ok(state.steps <= 9, 'no row-by-row search after prepending');
      if (mode==='model') {
        await click('#toc-list [data-entry-id="turn-key:user:u121"]');
        await wait(()=>ui("return h.dataset.navigation==='located' && !!document.querySelector('[data-toc-located=\"turn-key:user:u121\"]')"));
        assert.deepEqual(await ui('return window.trace.map(t=>t.start)'),[121]);
      }
      if (!goal) assert.ok(state.steps <= 12, 'at most one visit per loaded edge');
      if (mode==='skew') assert.ok(state.steps <= 6, 'bounded corrections over an unusually tall answer');
      if (mode==='deferred') assert.ok(state.steps <= 6 && !state.methods.includes('mounted-edge-anchor'), 'a delayed viewport should still refine the initial jump');
      if (mode==='solo') assert.ok(state.steps <= 12, 'a one-row window should still reach the previous page');
      if (mode==='batch') {
        assert.deepEqual(await ui('return window.batches'),[[100,'abc+def=',10,10],[100,'abc+def=',10,10]]);
        assert.ok(state.steps<=3);
        const after=await ui("return fetch('/backend-api/conversations/'+location.pathname.slice(3)+'?before=42&num_turns=10').then(r=>r.json())");
        assert.equal(after.turns,10,'page-size rule should be released on successful navigation');
      }
    } catch (e) { failures.push(mode+': '+e.message); }
  }
  assert.deepEqual(failures,[]);
} finally {await close();}
