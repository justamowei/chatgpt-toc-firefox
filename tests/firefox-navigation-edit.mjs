
import assert from 'node:assert/strict';
import { By } from 'selenium-webdriver';
import { fixtureSession } from './firefox-session.mjs';

const { driver, url, optionsUrl, close } = await fixtureSession('artifacts/firefox-navigation-edit', {
  handleRequest(request, response) {
    const parsed = new URL(request.url, 'http://localhost');
    const edited = parsed.searchParams.has('edited');
    if (parsed.searchParams.has('gap')) {
      response.setHeader('Content-Type', 'text/html');
      response.end(`<!doctype html><meta charset="utf-8">
        <main style="height:500px;overflow:auto;overflow-anchor:none"><div style="height:7000px;position:relative">
        ${[0, 3000, 6000].map((top, i) =>
          '<section data-turn-key="g' + i + '" style="position:absolute;top:' + top +
          'px"><div data-user-message-bubble data-message-id="g' + i + '">Gap ' + i + '</div></section>').join('')}
        </div></main><script>
        const root=document.querySelector('main'), target=root.querySelector('[data-turn-key=g1]');
        window.dropTarget=()=>{target.remove();root.scrollTop=6000};
        root.addEventListener('scroll',()=>{
          if(!target.isConnected && Math.abs(root.scrollTop-3000)<400)root.firstElementChild.insertBefore(target,root.querySelector('[data-turn-key=g2]'));
        });
        </script>`);
      return true;
    }
    const markup = [
      ['q0', 'First prompt'],
      [edited ? 'q1-new' : 'q1', edited ? 'Edited question' : 'Old question'],
      ...(edited ? [] : [['q2', 'Old continuation'], ['q3', 'Last prompt']]),
    ].map(([id, text]) => '<section data-turn-key="' + id + '"><div data-user-message-bubble data-message-id="' + id + '">' + text + '</div></section>').join('');
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><meta charset="utf-8"><style>main{height:500px;overflow:auto;overflow-anchor:none}section{height:750px}</style>' +
      '<main>' + markup +
      '<section data-turn-key="label"><div data-user-message-bubble><span>你說：</span></div></section></main>' +
      '<script>' +
      'const main=document.querySelector("main"); let follow=true;' +
      'main.addEventListener("wheel",event=>{if(event.deltaY<0) follow=false});' +
      'main.addEventListener("scroll",()=>{if(window.arm&&follow&&main.scrollTop<main.scrollHeight-main.clientHeight-2)setTimeout(()=>{main.scrollTop=main.scrollHeight},500)});' +
      'window.edit=()=>{ let section=main.querySelector("[data-turn-key=q1]");section.innerHTML=' +
      "'<textarea id=\"edit\">Old question</textarea><button id=\"save\">送出</button>';" +
      'document.getElementById("save").onclick=()=>{const editor=document.getElementById("edit");const replacement=document.createElement("section");replacement.dataset.turnKey="q1-new";' +
      'const bubble=document.createElement("div");bubble.dataset.userMessageBubble="";bubble.dataset.messageId="q1-new";bubble.textContent=editor.value;replacement.append(bubble);section.replaceWith(replacement);' +
      'for(const id of ["q2","q3"])main.querySelector("[data-turn-key="+id+"]").remove();history.replaceState({},"","?edited");};};</script>');
    return true;
  },
});
const js = (code, ...args) => driver.executeScript(code, ...args);
const wait = (predicate, reason) => driver.wait(predicate, 15000, reason);
const rows = () => js("return [...document.getElementById('chatgpt-toc-root').shadowRoot.querySelectorAll('#toc-list [data-entry-id]')].map(e=>[e.dataset.entryId,e.textContent]);");
const click = selector => js("document.getElementById('chatgpt-toc-root').shadowRoot.querySelector(arguments[0]).click()", selector);
const open = async page => {
  await driver.get(page);
  await wait(() => js("return !!document.getElementById('chatgpt-toc-root')"), 'panel');
  await js("const t=document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('.toggle');if(t.getAttribute('aria-expanded')!=='true')t.click()");
};
const saved = () => js("return document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('#toc-scope').textContent.includes('已儲存於本機')");
try {
  await driver.get(optionsUrl);
  await wait(() => js("return (async()=>(await browser.scripting.getRegisteredContentScripts({ids:['chatgpt-toc']})).length===1)()"), 'content script registration');
  await open(url);
  await wait(async () => (await rows()).length === 4, 'initial directory excludes role-shaped label');
  assert.deepEqual((await rows()).map(([id])=>id), ['q0','q1','q2','q3']);
  await wait(saved, 'old directory persisted');
  await js("const root=document.querySelector('main');root.scrollTop=root.scrollHeight;window.arm=true;");
  await click('#toc-list [data-entry-id="q1"]');
  await wait(() => js("return document.getElementById('chatgpt-toc-root').dataset.navigation==='located'"), 'leaves follow-bottom and locates');
  await driver.sleep(650);
  const top = await js("return document.querySelector('[data-message-id=q1]').getBoundingClientRect().top-document.querySelector('main').getBoundingClientRect().top");
  assert.ok(Math.abs(top)<4, 'target stays aligned');
  await js("window.edit();document.getElementById('edit').value='Edited question'");
  await driver.findElement(By.id('save')).click();
  const expected = [['q0','First prompt'],['q1-new','Edited question']];
  await wait(async () => JSON.stringify(await rows()) === JSON.stringify(expected), 'trusted edit replaces old branch');
  await wait(saved, 'replacement persisted');
  await open(url+'?edited');
  await wait(saved, 'edited cache restored');
  assert.deepEqual(await rows(), expected);
  await open(url.replace('/synthetic','/synthetic-gap')+'?gap');
  await wait(async () => (await rows()).length === 3, 'ordered gap directory');
  await js('window.dropTarget()');
  await click('#toc-list [data-entry-id="g1"]');
  await wait(() => js("return document.querySelector('[data-message-id=g1][data-toc-located=g1]')!==null"), 'unmounted target remounts between known neighbors');
  assert.ok(await js("return Math.abs(document.querySelector('[data-message-id=g1]').getBoundingClientRect().top-document.querySelector('main').getBoundingClientRect().top)<4"), 'gap target aligns');
  console.log('PASS: labels, bottom-follow release, target between mounted neighbors, edit replacement and cache reload');
} finally {
  await close();
}

