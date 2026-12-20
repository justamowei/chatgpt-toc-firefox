import assert from 'node:assert/strict';
import { By } from 'selenium-webdriver';
import { fixtureSession } from './firefox-session.mjs';
const id = '00000000-0000-4000-8000-000000000001';
let mode = 'ok', calls = 0;
const session = await fixtureSession('artifacts/firefox-background-history', {
  async handleRequest(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/c/')) {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end('<main style="overflow:auto;height:500px"><div style="height:1900px"></div>' +
        [127,128].map(i=>'<section data-turn-key="u'+i+'"><div data-user-message-bubble>Prompt '+i+'</div></section>').join('') +
        '</main><script>document.querySelector("main").scrollTop=1400</script>');
      return true;
    }
    res.setHeader('Content-Type','application/json');
    if (url.pathname === '/api/auth/session') {
      calls++;
      res.end(JSON.stringify({accessToken:'test-only'}));
      return true;
    }
    if (url.pathname !== '/backend-api/conversations/'+id) return false;
    calls++;
    assert.equal(req.headers.authorization, 'Bearer test-only');
    assert.equal(url.searchParams.get('num_turns'),'25');
    if (mode==='deny') { res.writeHead(403); res.end('{}'); return true; }
    const end = Number(url.searchParams.get('before') || 129), start = Math.max(0,end-25);
    const messages = Array.from({length:end-start},(_,k)=>({
      id:'u'+(start+k),author:{role:'user'},content:{content_type:'text',parts:['Prompt '+(start+k)]}
    }));
    await new Promise(resolve=>setTimeout(resolve,120));
    res.end(JSON.stringify({conversation_id:id,current_node:'u128',messages,
      page_info:{has_previous_page:start>0,start_cursor:String(start)}}));
    return true;
  }
});
const {driver,optionsUrl,close}=session;
const js=code=>driver.executeScript(code);
const ui=code=>js("const s=document.querySelector('#chatgpt-toc-root')?.shadowRoot;"+code);
const info=()=>ui("s.querySelector('#toc-diagnose').click();return JSON.parse(s.querySelector('#toc-diagnosis').textContent)");
const click=async selector=>{
  const root=await (await driver.findElement(By.id('chatgpt-toc-root'))).getShadowRoot();
  await (await root.findElement(By.css(selector))).click();
};
try {
  await driver.get(optionsUrl);
  await driver.wait(()=>js("return browser.scripting.getRegisteredContentScripts({ids:['chatgpt-toc']}).then(v=>v.length===1)"),10000);
  const work=await driver.getWindowHandle();
  await driver.switchTo().newWindow('tab');
  const chat=await driver.getWindowHandle();
  await driver.get(session.url.replace('synthetic',id));
  await driver.wait(()=>ui('return !!s'),5000);
  await ui("const t=s.querySelector('.toggle'); if(t.getAttribute('aria-expanded')!=='true')t.click();s.querySelector('#toc-complete').click()");
  await driver.sleep(400);
  assert.equal(calls,0);
  const initial=await info();
  console.log('initial',initial.mounted);
  assert.equal(initial.mounted,2);
  await click('#toc-complete');
  await driver.switchTo().window(work);
  await driver.wait(()=>calls===8,10000);
  await driver.sleep(600);
  await driver.switchTo().window(chat);
  const result=await info();
  console.log(result.history, result.mounted);
  assert.equal(result.history.state,'loaded');
  assert.equal(result.collected,129);
  assert.equal(result.mounted,2);
  assert.equal(await js("return document.querySelector('main').scrollTop"),1400);
  assert.equal((await driver.getAllWindowHandles()).length,2);
  const rows=()=>ui("return Array.from(s.querySelectorAll('#toc-list [data-entry-id]'),x=>x.textContent)");
  assert.deepEqual(await rows(),Array.from({length:129},(_,i)=>'Prompt '+i));
  await click('#toc-complete');
  await click('#toc-stop');
  await driver.sleep(400);
  assert.equal((await info()).history.state,'cancelled');
  mode='deny';
  await click('#toc-complete');
  await driver.wait(async()=> (await info()).history.state==='access-denied',3000);
  assert.equal((await rows()).length,129);
  // Only the latest 16 prompts occupy scroll space. Each visit to the
  // upper edge adds 16 more, keeping the current prompt in view.
  await js(`
    const root=document.querySelector('main'), inner=document.createElement('div');
    root.replaceChildren(inner);
    let first=113;
    function draw(){
      inner.style.height=(129-first)*1000+'px';
      const start=Math.min(127,first+Math.floor(root.scrollTop/1000));
      inner.replaceChildren();
      inner.style.position='relative';
      for(let n=start;n<=start+1;n++){
        const row=document.createElement('section');
        row.dataset.turnKey='u'+n;
        row.style.cssText='position:absolute;height:40px;top:'+(n-first)*1000+'px';
        row.innerHTML='<div data-user-message-bubble>Prompt '+n+'</div>';
        inner.append(row);
      }
    }
    document.addEventListener('reset-tail',()=>{first=113;draw();root.scrollTop=15000;draw()});
    root.style.overflowAnchor='none';
    draw();root.scrollTop=15000;draw();
    let busy=false;
    root.addEventListener('scroll',()=>{
      if(document.body.dataset.paging && first && root.scrollTop<2){
        if(busy)return;
        busy=true;
        setTimeout(()=>{
          first=Math.max(0,first-16);
          draw();
          if(document.body.dataset.paging==='late' && first){
            setTimeout(()=>{root.scrollTop=1245;busy=false},110);
          }else busy=false;
        },80);
        return;
      }
      if(first && root.scrollTop<2){
        const delta=Math.min(16,first);
        first-=delta;
        inner.style.height=(129-first)*1000+'px';
        root.scrollTop=delta*1000;
      }
      draw();
    });
  `);
  await driver.sleep(350);
  const stamp=await js('return performance.timeOrigin');
  const start=Date.now();
  await click('[data-entry-id="turn-key:user:u0"].entry');
  await driver.wait(()=>ui("return document.querySelector('#chatgpt-toc-root').dataset.navigation==='located' && document.querySelector('[data-chatgpt-toc-highlight]')?.textContent==='Prompt 0'"),15000);
  const head=(await info()).navigation;
  console.log('cold first',head.load,head.edgeBatches,Date.now()-start);
  assert.equal(head.lastAttempt.method,'history-edge');
  assert.ok(head.edgeBatches>=7 && head.load.steps<=3);
  assert.equal(await js('return performance.timeOrigin'),stamp);
  await js("document.dispatchEvent(new Event('reset-tail'))");
  await driver.sleep(350);
  for(const mode of ['fixed','late']){
    await js("document.body.dataset.paging='"+mode+"'");
    const started=Date.now();
    await click('[data-entry-id="turn-key:user:u0"].entry');
    await driver.wait(()=>ui("return document.querySelector('#chatgpt-toc-root').dataset.navigation==='located' && document.querySelector('[data-chatgpt-toc-highlight]')?.textContent==='Prompt 0'"),15000);
    const nav=(await info()).navigation;
    console.log(mode,nav.load,nav.edgeBatches,nav.edgeReentries,Date.now()-started);
    assert.ok(nav.timings.some(t=>t.method==='history-edge'));
    assert.ok(nav.timings.every(t=>t.method==='history-edge'||t.method==='align'));
    if(mode==='fixed')assert.ok(nav.edgeReentries>=7);
    assert.ok(nav.load.steps<=3);
    assert.equal(await js('return performance.timeOrigin'),stamp);
    await js("delete document.body.dataset.paging;document.dispatchEvent(new Event('reset-tail'))");
    await driver.sleep(350);
  }
  for (const target of [4,121,35]) {
    if (target===35) {
      await js("const root=document.querySelector('main'); root.scrollTop+=250; root.querySelectorAll('section').forEach(s=>s.style.height='40px')");
      await driver.sleep(250);
    }
    await ui("s.querySelectorAll('#toc-list [data-entry-id]')["+target+"].click()");
    await driver.wait(()=>ui("return document.querySelector('#chatgpt-toc-root').dataset.navigation!=='loading'"),15000).catch(async e=>{console.log((await info()).navigation);throw e;});
    const nav=(await info()).navigation;
    console.log(target,nav.stopReason,nav.load,nav.lastAttempt?.method,nav.weightedJumps);
    assert.equal(nav.stopReason,'located');
    assert.ok(nav.load.steps<=(target===4?10:3));
    assert.equal(await js("return document.querySelector('[data-chatgpt-toc-highlight]')?.textContent"),'Prompt '+target);
  }
  console.log('PASS hidden paging, order, mounted count, scroll, explicit click, cancel and denial');
} finally {await close();}
