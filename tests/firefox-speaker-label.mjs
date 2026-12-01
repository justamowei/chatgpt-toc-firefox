import assert from 'node:assert/strict';
import { fixtureSession } from './firefox-session.mjs';

const { driver, url, optionsUrl, close } = await fixtureSession('artifacts/firefox-speaker-label', {
  handleRequest(request, response) {
    response.setHeader('Content-Type', 'text/html');
    const offscreen = new URL(request.url, 'http://localhost').searchParams.has('offscreen');
    response.end('<!doctype html><meta charset="utf-8"><main style="height:500px;overflow:auto">' +
      (offscreen ? '' : '<section data-turn-key="label-only"><div data-conversation-role="user">你說：</div></section>' +
      '<section data-turn-key="label-bubble"><div data-conversation-role="user">你說：</div><div data-user-message-bubble data-message-id="label-bubble">你說：</div></section>' +
      '<section data-turn-key="label-message"><div data-message-author-role="user" data-message-id="label-message">你&#x202e; 說 ：</div></section>' +
      '<section data-turn-key="label-with-control"><div data-user-message-bubble data-message-id="label-with-control">你說：<button>Copy</button></div></section>') +
      '<section data-turn-key="message"><div data-user-message-bubble data-message-id="with-prefix"><h5 class="sr-only">你說：</h5><p>你說：這是正文</p></div></section>' +
      '<section data-turn-key="heading-marker"><h5 data-user-message-bubble data-message-id="heading-label">你說：</h5><div data-message-author-role="user" data-message-id="body">Actual prompt</div></section>' +
      '<section data-turn-key="attachment"><div data-user-message-bubble data-message-id="attachment">你說：<img alt="Attachment fixture" width="32" height="32"></div></section>' +
      '<div style="height:700px"></div></main>');
    return true;
  },
});
const js = (code, ...args) => driver.executeScript(code, ...args);
const wait = (check, message) => driver.wait(check, 10000, message);
const context = url.replace('/synthetic', '/speaker-label');
const rows = () => js("return [...document.getElementById('chatgpt-toc-root').shadowRoot.querySelectorAll('#toc-list [data-entry-id]')].map(row => [row.dataset.entryId, row.textContent]);");
const expectedRows = [['attachment', '〔附件或非文字提問〕'], ['body', 'Actual prompt'], ['saved', '以前保存的提問'], ['with-prefix', '你說：這是正文']];
const open = async page => {
  await driver.get(page);
  await wait(() => js("return !!document.getElementById('chatgpt-toc-root')"), 'extension panel');
  await js("const toggle = document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('.toggle'); if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();");
};

try {
  await driver.get(optionsUrl);
  await wait(() => js("return (async() => (await browser.scripting.getRegisteredContentScripts({ids:['chatgpt-toc']})).length === 1)();"), 'script registration');
  await js("return (async()=>{ const [context, entries]=arguments; await browser.storage.local.set({'toc-index-v1':{version:1,records:[{touched:1,state:" +
    "{version:1,context,branch:null,entries,segments:[{ids:entries.map(e=>e.id),ordered:true}],quarantine:[],limitReason:null}}]}}); })();", context,
    [
      { id: 'saved', text: '以前保存的提問', stable: true },
      { id: 'stale-label', text: '你說：', stable: true },
      { id: 'stale-exempted-label', text: '你說：', stable: true, literalSpeakerLabel: true },
    ]);

  await open(context);
  await wait(async () => (await rows()).some(([id]) => id === 'saved'), 'old cache restored');
  assert.deepEqual((await rows()).sort(), expectedRows);
  await wait(() => js("return document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('#toc-scope').textContent.includes('已儲存於本機');"), 'cleaned cache saved');

  await open(context + '?offscreen');
  await wait(async () => (await rows()).some(([id]) => id === 'saved'), 'cleaned cache restored');
  assert.deepEqual((await rows()).sort(), expectedRows);
  console.log('PASS: standalone labels with message IDs are excluded, old label entries are cleaned, and prompt bodies and attachments survive refresh.');
} finally {
  await close();
}
