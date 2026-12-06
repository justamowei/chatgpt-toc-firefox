import assert from 'node:assert/strict';
import { fixtureSession } from './firefox-session.mjs';

const { driver, url, optionsUrl, close } = await fixtureSession('artifacts/firefox-directory-tail', {
  handleRequest(request, response) {
    const query = new URL(request.url, 'http://localhost').searchParams;
    const tail = query.has('tail');
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html><main style="height:500px;overflow:auto">
      <div style="height:1000px"></div>
      <div data-user-message-bubble data-message-id="${tail ? 'q128' : 'q64'}">Question ${tail ? '128' : '64'}</div>
      <div data-message-author-role="assistant" data-message-id="reply" style="height:1600px">Answer</div>
    </main><script>document.querySelector('main').scrollTop=${tail && !query.has('above') ? '10000' : '1000'}</script>`);
    return true;
  },
});

const js = (code, ...args) => driver.executeScript(code, ...args);
const wait = (condition, message) => driver.wait(condition, 10000, message);
const context = url.replace('/synthetic', '/directory-tail');
const expected = Array.from({ length: 129 }, (_, index) => 'q' + index);
const rows = () => js("return [...document.getElementById('chatgpt-toc-root').shadowRoot.querySelectorAll('#toc-list [data-entry-id]')].map(button => button.dataset.entryId);");
const open = async (page) => {
  await driver.get(page);
  await wait(() => js("return !!document.getElementById('chatgpt-toc-root');"), 'extension panel');
  await js("const toggle = document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('.toggle'); if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();");
  await wait(async () => (await rows()).length === expected.length, 'restore 129 cached questions');
};

try {
  await driver.get(optionsUrl);
  await wait(() => js("return (async() => (await browser.scripting.getRegisteredContentScripts({ ids: ['chatgpt-toc'] })).length === 1)();"), 'content script registration');
  await js(`return (async () => {
    const [context, expected] = arguments;
    const groups = [expected.slice(0, 65), ['q128'], expected.slice(65, 128)];
    const entries = groups.flat().map(id => ({ id, text: 'Question ' + id.slice(1), stable: true }));
    const state = { version: 1, context, branch: null, entries, segments: groups.map(ids => ({ ids, ordered: true })), quarantine: [], limitReason: null };
    await browser.storage.local.set({ 'toc-index-v1': { version: 1, records: [{ state, touched: 1 }] } });
  })();`, context, expected);

  await open(context);
  assert.equal((await rows()).indexOf('q128'), 65, 'an offscreen cached prompt is still listed');
  await open(context + '?tail&above');
  assert.equal((await rows()).indexOf('q128'), 65, 'the last mounted prompt above the bottom does not establish the end');
  await open(context + '?tail');
  assert.equal(await js("return document.querySelector('[data-user-message-bubble]').getBoundingClientRect().bottom < 0;"), true,
    'the final prompt itself is above the viewport at the end of its long answer');
  assert.deepEqual(await rows(), expected, 'put the observed final prompt last');
  await wait(() => js("return document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('#toc-scope').textContent.includes('已儲存於本機');"), 'save the corrected order');
  await open(context);
  assert.deepEqual(await rows(), expected, 'preserve the corrected order with the final prompt unmounted');
  console.log('PASS: 129 rows with the final prompt reordered and restored.');
} finally {
  await close();
}
