import assert from 'node:assert/strict';
import { By } from 'selenium-webdriver';
import { fixtureSession } from './firefox-session.mjs';

const count = 129;
const { driver, url, optionsUrl, close } = await fixtureSession('artifacts/firefox-window', {
  handleRequest(_, response) {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><main data-scroll-root style="height:650px;overflow:auto;overflow-anchor:none">
      <div style="position:relative;height:${count*1000}px"></div></main><script>
      const root = document.querySelector('main'), turns = root.firstElementChild;
      let first = ${count-2}, pending = false;
      window.stats = { lastMs:0, batches:0, hidden:0, focused:0 };
      function render(){
        turns.replaceChildren();
        for(let i=first;i<=first+1;i++) for(const role of ['user','assistant']){
          const user=role==='user', turn=document.createElement('section'), bubble=document.createElement('div');
          turn.dataset.testid='conversation-turn-'+(i*2+Number(!user));
          turn.dataset.turn=role;
          turn.dataset.turnId=bubble.dataset.messageId=role+'-'+i;
          turn.style.cssText='position:absolute;inset-inline:16px;top:'+(i*1000+(user?0:80))+'px;height:'+(user?80:920)+'px';
          bubble.dataset.messageAuthorRole=role;
          bubble.textContent='Local '+role+' '+i;
          turn.append(bubble); turns.append(turn);
        }
      }
      let started;
      root.addEventListener('scroll',()=>{
        if(pending||!first||Math.abs(root.scrollTop-first*1000)>2) return;
        started ??= performance.now();
        pending=true;
        setTimeout(()=>{
          stats.lastMs=Math.round(performance.now()-started);stats.batches++;stats.hidden+=Number(document.hidden);stats.focused+=Number(document.hasFocus());
          pending=false;first--;render();
        },90);
      });
      render();root.scrollTop=${(129-1)*1000};
      </script>`);
    return true;
  },
});
const js = (code,...args)=>driver.executeScript(code,...args);
const panel = code => js("const h=document.getElementById('chatgpt-toc-root'), s=h?.shadowRoot; "+code);
const wait = (condition,ms=7000)=>driver.wait(condition,ms,'window collection',150);
const click = async () => {
  const host = await driver.findElement(By.id('chatgpt-toc-root'));
  const shadow = await host.getShadowRoot();
  await (await shadow.findElement(By.id('toc-separate'))).click();
};
const windows = ()=>js('return browser.windows.getAll({populate:true}).then(ws=>ws.map(w=>({id:w.id,focused:w.focused,width:w.width,left:w.left,tabs:w.tabs.map(t=>t.id)})))');
async function open(suffix) {
  await driver.get(url+suffix);
  await wait(()=>panel('return !!s'));
  await panel("const t=s.querySelector('.toggle'); if(t.getAttribute('aria-expanded')!=='true')t.click()");
  await wait(()=>panel("return s.querySelectorAll('#toc-list [data-entry-id]').length===2"));
}
try {
  await driver.get(optionsUrl);
  await wait(()=>js("return browser.scripting.getRegisteredContentScripts({ids:['chatgpt-toc']}).then(v=>v.length===1)"));
  await driver.manage().window().setRect({x:0,y:0,width:710,height:810});
  const work=await driver.getWindowHandle();
  await driver.switchTo().newWindow('tab');
  await open('-window');
  const stamp=await js('return performance.timeOrigin');
  await panel("s.querySelector('#toc-separate').click()");
  await driver.sleep(200);
  assert.equal(await panel("return h.dataset.navigation"),null);
  await click();
  await driver.sleep(650);
  await driver.switchTo().window(work);
  const split=await windows();
  console.log('split',split);
  assert.equal(split.length,2);
  assert.equal(split[0].width,split[1].width);
  assert.ok(Math.abs(split[0].left-split[1].left)>=150);
  const origin=split.find(w=>w.focused);
  const target=split.find(w=>!w.focused).tabs[0];
  const restored=async()=>{
    const ws=await windows();
    return ws.length===1 && ws[0].id===origin.id && ws[0].tabs[1]===target;
  };
  const switchChat=async()=>driver.switchTo().window((await driver.getAllWindowHandles()).find(w=>w!==work));
  if(process.env.TOC_FULL_WAIT){
    await wait(restored,105000);
    await switchChat();
  } else {
    await driver.sleep(18500);
    await switchChat();
    await wait(()=>panel("return s.querySelector('#toc-stop').textContent==='結束等待'"));
    await panel("s.querySelector('#toc-stop').click()");
    await driver.sleep(500);
    await driver.switchTo().window(work);
    await wait(restored);
    await switchChat();
  }
  assert.equal(await js('return performance.timeOrigin'),stamp);
  const stats=await js('return window.stats');
  console.log('stats',stats);
  assert.equal(stats.batches,127);
  if(process.env.TOC_FULL_WAIT) assert.equal(await panel("s.querySelector('#toc-diagnose').click();return JSON.parse(s.querySelector('#toc-diagnosis').textContent).navigation.stopReason"),'wait-limit');
  assert.ok(stats.focused<10 && stats.hidden<10);
  assert.deepEqual(await panel("return Array.from(s.querySelectorAll('#toc-list [data-entry-id]'),x=>x.dataset.entryId)"),
    Array.from({length:count},(_,i)=>'user-'+i));
  const wide = await js('return screen.availWidth');
  await driver.manage().window().setRect({x:0,y:0,width:wide,height:810});
  await open('-cancel');
  await click();
  await driver.sleep(1100);
  await driver.switchTo().window(work);
  const tiled = await windows();
  console.log('tiled', tiled);
  assert.equal(tiled.find(w=>w.id===origin.id).width, wide-200);
  assert.equal(tiled.find(w=>w.id!==origin.id).width, wide);
  await switchChat();
  await panel("s.querySelector('#toc-stop').click()");
  await driver.sleep(650);
  await driver.switchTo().window(work);
  await wait(restored);
  assert.equal((await windows())[0].width,wide);
  await switchChat();
  assert.equal(await panel('return h.dataset.navigation'),'cancelled');
  console.log('PASS: 129 ordered prompts, same document, return to original index and cancellation');
} finally {await close();}
