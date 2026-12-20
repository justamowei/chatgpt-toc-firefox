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
    document.addEventListener('fixture-first',()=>{first=0;draw();root.scrollTop=0;draw()});
    document.addEventListener('fixture-last',()=>{first=113;draw();root.scrollTop=15000;draw()});
    root.style.overflowAnchor='none';
    draw();root.scrollTop=15000;draw();
    root.addEventListener('scroll',()=>{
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
  // Cold target is absent from entries. Only the ID handle can load it.
  const initialStamp=await js('return performance.timeOrigin');
  await js(`
    const script=document.createElement('script');
    script.textContent=arguments[0];
    document.body.append(script);
  `.replace('arguments[0]', JSON.stringify(`
    (() => {
      const root=document.querySelector('main');
      const props={conversationId:'${id}',entries:[{turnKey:'last',turn:{messageIds:['u128']}}],
        turnListApi:{scrollToKey(){document.body.dataset.wrongKey='yes'}}};
      const fiber={memoizedProps:props,ref:{current:{scrollToMessage(id){
        if(id==='u0')document.dispatchEvent(new Event('fixture-first'));
      }}}};
      root.__reactFiber$partial=fiber;
      document.addEventListener('fixture-key-only',()=>delete fiber.ref);
      document.addEventListener('fixture-remove',()=>delete root.__reactFiber$partial);
    })();
  `)));
  for(const kind of ['direct-mounted','missing']){
    await click('[data-entry-id="turn-key:user:u0"].entry');
    await driver.wait(()=>ui("return document.querySelector('#chatgpt-toc-root').dataset.navigation==='located' && document.querySelector('[data-chatgpt-toc-highlight]')?.textContent==='Prompt 0'"),15000);
    const nav=(await info()).navigation;
    console.log('last to first',nav.nativeJump,nav.load.steps,nav.lastAttempt?.method);
    assert.equal(nav.nativeJump,kind);
    if(kind==='direct-mounted') assert.equal(nav.load.steps,0);
    else {assert.equal(nav.lastAttempt.method,'history-head');assert.ok(nav.load.steps<=9);}
    assert.equal(await js('return performance.timeOrigin'),initialStamp);
    assert.equal(await js('return document.body.dataset.wrongKey'),null);
    await js("document.dispatchEvent(new Event('fixture-key-only'));document.dispatchEvent(new Event('fixture-last'))");
    await driver.sleep(350);
  }
  await js("document.dispatchEvent(new Event('fixture-remove'))");
  // The controller lives on a
  // sibling of the visible rows, reachable only from the committed root.
  const coldStamp=await js("return performance.timeOrigin");
  await js(`
    const script=document.createElement('script');
    script.textContent=${JSON.stringify(`
      (() => {
        const main=document.querySelector('main');
        const old={}, committed={};
        old.alternate=committed; old.stateNode={current:committed};
        const row={return:committed};
        const list={return:committed,memoizedProps:{
          conversationId:'${id}',
          entries:[{turnKey:'cold',turn:{messageIds:['u117']}}],
          turnListApi:{scrollToKey(key){
            if(key==='cold') main.scrollTop=4000;
          }}
        }};
        committed.child=row;row.sibling=list;
        main.__reactFiber$cold={return:old};
        main.querySelector('section').__reactFiber$cold={return:old};
        document.addEventListener('detach-cold',()=>delete main.__reactFiber$cold);
      })()
    `)};
    document.body.append(script);
  `);
  await click('[data-entry-id="turn-key:user:u117"].entry');
  await driver.wait(()=>ui("return document.querySelector('#chatgpt-toc-root').dataset.navigation==='located'"),10000);
  const cold=(await info()).navigation;
  console.log('cold sibling',cold.nativeJump,cold.load.steps);
  assert.equal(cold.nativeJump,'key-mounted');
  assert.equal(cold.load.steps,0);
  assert.equal(await js("return performance.timeOrigin"),coldStamp);
  assert.equal(await js("return document.querySelector('[data-chatgpt-toc-highlight]')?.textContent"),'Prompt 117');
  await js("document.dispatchEvent(new Event('detach-cold'));document.querySelector('main').scrollTop=15000");
  await driver.sleep(350);
  for (const target of [4,121,35]) {
    if (target===35) {
      await js("const root=document.querySelector('main'); root.scrollTop+=250; root.querySelectorAll('section').forEach(s=>s.style.height='40px')");
      await driver.sleep(250);
    }
    await ui("s.querySelectorAll('#toc-list [data-entry-id]')["+target+"].click()");
    await driver.wait(()=>ui("return document.querySelector('#chatgpt-toc-root').dataset.navigation!=='loading'"),15000).catch(async e=>{console.log((await info()).navigation);throw e;});
    const nav=(await info()).navigation;
    console.log(target,nav.stopReason,nav.load,nav.lastAttempt?.method);
    assert.equal(nav.stopReason,'located');
    assert.ok(nav.load.steps<=(target===4?10:3));
    assert.equal(await js("return document.querySelector('[data-chatgpt-toc-highlight]')?.textContent"),'Prompt '+target);
  }
  const stamp=await js('return performance.timeOrigin');
  // Install synthetic React ancestry in the page world, not the add-on.
  await js(`
    const script=document.createElement('script');
    script.textContent=arguments[0];
    document.body.append(script);
  `.replace('arguments[0]', JSON.stringify(`
    const attach = () => {
      const root=document.querySelector('main');
      const props={conversationId:'${id}', entries:Array.from({length:129},(_,n)=>({turnKey:'key'+n,turn:{messageIds:['u'+n]}}))};
      const go = n => {
        document.body.dataset.nativeTarget=n;
        root.scrollTop=(n-1)*1000;
      };
      const fiber={memoizedProps:props};
      const mode=document.body.dataset.mode;
      if(mode==='message' || mode==='direct-noop') fiber.ref={current:{scrollToMessage:id=>go(+id.slice(1))}};
      else props.turnListApi={scrollToKey:(key,pick,opts)=>{
        if(mode==='delay'){
          document.body.dataset.pending='yes';
          setTimeout(()=>{if(!opts.signal.aborted)go(+key.slice(3))},700);
          return;
        }
        if(opts.align==='top' && mode!=='noop') go(+key.slice(3));
      }};
      if(mode==='direct-noop'){props.entries=[];fiber.ref.current.scrollToMessage=()=>{};}
      if(mode==='missing') props.entries=[];
      if(mode==='wrong') props.conversationId='other';
      if(mode==='ambiguous') props.entries.push(props.entries[65]);
      for(const node of root.querySelectorAll('section'))node.__reactFiber$fixture=fiber;
    };
    document.addEventListener('fixture-attach', attach);
  `)));
  for(const [mode,target,expected] of [['key',85,'key-mounted'],['message',12,'message-mounted'],
    ['direct-noop',78,'direct-no-mount'],['missing',96,'missing'],['wrong',44,'no-conversation'],['ambiguous',65,'ambiguous'],['noop',21,'key-no-mount']]){
    await js("document.body.dataset.mode='"+mode+"';delete document.body.dataset.nativeTarget; document.dispatchEvent(new Event('fixture-attach'))");
    await click('[data-entry-id="turn-key:user:u'+target+'"].entry');
    await driver.wait(()=>ui("return document.querySelector('#chatgpt-toc-root').dataset.navigation==='located' && document.querySelector('[data-chatgpt-toc-highlight]')?.textContent==='Prompt "+target+"'"),8000);
    const nav=(await info()).navigation;
    console.log(mode,nav.nativeJump,nav.load.steps);
    assert.equal(nav.nativeJump,expected);
    if(expected.endsWith('-mounted')) assert.equal(nav.load.steps,0);
    else assert.equal(await js('return document.body.dataset.nativeTarget'),null);
    assert.equal(await js('return performance.timeOrigin'),stamp);
  }
  await js("document.body.dataset.mode='delay';document.dispatchEvent(new Event('fixture-attach'))");
  await click('[data-entry-id="turn-key:user:u66"].entry');
  await driver.wait(()=>js("return document.body.dataset.pending==='yes'"),2000);
  await click('#toc-stop');
  await driver.sleep(850);
  assert.equal(await js('return document.body.dataset.nativeTarget'),null);
  assert.equal(await ui("return document.querySelector('#chatgpt-toc-root').dataset.navigation"),'cancelled');
  console.log('PASS hidden paging, order, mounted count, scroll, explicit click, cancel and denial');
} finally {await close();}
