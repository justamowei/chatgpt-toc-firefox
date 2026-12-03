import assert from 'node:assert/strict';
import { fixtureSession } from './firefox-session.mjs';

const count = 84;
const messageIds = Array.from({ length: count }, (_, i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0'));
const { driver, url, optionsUrl, close } = await fixtureSession('artifacts/firefox-native-navigation', {
  handleRequest(request, response) {
    const address = new URL(request.url, 'http://localhost');
    const mode = address.pathname.split('/').at(-1);
    const target = messageIds.indexOf(address.searchParams.get('messageId'));
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><meta charset="utf-8"><main style="height:550px;overflow:auto;overflow-anchor:none">
      <div style="position:relative;height:${count * 1000}px"></div></main>
      <form><textarea id="prompt-textarea">${mode === 'draft' ? 'Unsent synthetic draft' : ''}</textarea></form>
      <script>
      const ids = ${JSON.stringify(messageIds)}, root = document.querySelector('main'), turns = root.firstElementChild;
      const target = ${target}, mode = ${JSON.stringify(mode)};
      const initial = target >= 0 && mode !== 'ignored' ? target : ids.length - 1;
      const nodes = new Map();
      function mount(rank) {
        const wanted = new Set([ids.length - 1]);
        for (let i = Math.max(0, rank - 1); i <= Math.min(ids.length - 1, rank + 1); i++) wanted.add(i);
        for (const [i, node] of nodes) if (!wanted.has(i)) { node.remove(); nodes.delete(i); }
        for (const i of [...wanted].sort((a,b) => a-b)) {
          if (nodes.has(i)) continue;
          const section = document.createElement('section');
          section.dataset.turnKey = ids[i];
          section.style.cssText = 'position:absolute;inset-inline:16px;top:' + (i * 1000) + 'px;height:1000px';
          const bubble = document.createElement('div');
          bubble.dataset.userMessageBubble = '';
          bubble.style.height = '60px';
          bubble.textContent = 'Local prompt ' + i + (mode === 'changed' && i === target ? ' changed' : '');
          section.append(bubble);
          const after = [...nodes.keys()].filter(key => key > i).sort((a,b) => a-b)[0];
          turns.insertBefore(section, nodes.get(after) ?? null);
          nodes.set(i, section);
        }
      }
      mount(initial);
      root.scrollTop = initial * 1000;
      root.addEventListener('scroll', () => mount(Math.floor((root.scrollTop + 2) / 1000)));
      if (target >= 0) history.replaceState({}, '', location.pathname);
      </script>`);
    return true;
  },
});
const js = (code, ...args) => driver.executeScript(code, ...args);
const wait = (check, note, ms = 12000) => driver.wait(check, ms, note, 100);
const page = mode => url.replace('/synthetic', '/' + mode);
const rowId = index => 'turn-key:user:' + messageIds[index];
const click = selector => js("document.getElementById('chatgpt-toc-root').shadowRoot.querySelector(arguments[0]).click();", selector);
const state = () => js(`
  const root = document.getElementById('chatgpt-toc-root');
  if (!root) return null;
  const shadow = root.shadowRoot;
  const indicator = shadow.querySelector('.nav-progress');
  return {
    navigation: root.dataset.navigation,
    restored: root.dataset.restored,
    highlight: document.querySelector('[data-chatgpt-toc-highlight]')?.getAttribute('data-chatgpt-toc-highlight'),
    status: shadow.querySelector('#toc-status').textContent,
    progress: indicator.textContent,
    progressVisible: indicator.getClientRects().length > 0,
    count: shadow.querySelectorAll('#toc-list [data-entry-id]').length,
    request: new URL(performance.getEntriesByType('navigation')[0].name).searchParams.get('messageId'),
    urlHasMessageId: new URL(location.href).searchParams.has('messageId'),
    top: document.querySelector('main').scrollTop,
  };
`);
async function open(mode) {
  await driver.get(page(mode));
  await wait(() => state(), 'extension panel');
  await js("const button = document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('.toggle'); if (button.getAttribute('aria-expanded') !== 'true') button.click();");
  await wait(async () => (await state())?.count === count, 'restored directory');
}
const navigate = index => click(`#toc-list [data-entry-id="${rowId(index)}"]`);
async function diagnostic() {
  await click('#toc-diagnose');
  return js("return JSON.parse(document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('#toc-diagnosis').textContent).navigation;");
}

try {
  await driver.get(optionsUrl);
  await wait(() => js("return browser.scripting.getRegisteredContentScripts({ids:['chatgpt-toc']}).then(rows => rows.length === 1);"), 'fixture registration');
  const entries = messageIds.map((_, i) => ({ id: rowId(i), text: 'Local prompt ' + i, stable: true }));
  const records = ['native', 'draft', 'ignored', 'changed'].map(mode => ({
    touched: 1, state: {
      version: 1, context: page(mode), branch: null, entries,
      segments: [{ ids: entries.map(entry => entry.id), ordered: true }], quarantine: [], limitReason: null,
    },
  }));
  await js("return browser.storage.local.set({'toc-index-v1': {version: 1, records: arguments[0]}});", records);

  await open('native');
  await navigate(3);
  await wait(async () => (await state())?.highlight === rowId(3), 'native deep link verified');
  const landed = await state();
  assert.equal(landed.request, messageIds[3]);
  assert.equal(landed.urlHasMessageId, false);
  assert.equal(landed.progress, '');
  assert.equal((await diagnostic()).native, 'located');
  await click('#toc-back');
  await wait(async () => (await state())?.restored === 'true', 'return position survives reload');
  assert.equal((await state()).top, 83000);
  await navigate(3);
  await wait(async () => (await state())?.highlight === rowId(3), 'earlier prompt verified again');
  await click('.toggle');
  await click(`.mark[data-entry-id="${rowId(4)}"]`);
  await wait(async () => {
    const current = await state();
    return current?.progress === '↓ 跳轉' && current.progressVisible;
  }, 'downward mounted jump is visible in the collapsed rail');
  await wait(async () => (await state())?.highlight === rowId(4), 'mounted newer prompt verified');
  assert.equal((await state()).progressVisible, false);
  console.log('PASS: distant native link survives URL cleanup, verifies the prompt and preserves return position');
  console.log('PASS: collapsing keeps the direction visible until the mounted jump finishes');

  await open('draft');
  assert.equal(await js('return document.querySelector(`[data-turn-key="${arguments[0]}"]`) === null;', messageIds[70]), true);
  await click('.toggle');
  await click(`.mark[data-entry-id="${rowId(70)}"]`);
  await wait(async () => (await state())?.highlight === rowId(70), 'unmounted compact marker uses verified local navigation');
  assert.equal((await state()).request, null);
  assert.equal(await js("return document.getElementById('prompt-textarea').value;"), 'Unsent synthetic draft');
  console.log('PASS: the collapsed rail locates an unmounted cached prompt and preserves the draft');

  await open('ignored');
  await navigate(3);
  await wait(async () => {
    const current = await state();
    return current?.progress === '核對訊息' && !current.progressVisible && current.status.includes('核對 ChatGPT');
  }, 'native verification appears in the expanded panel');
  await wait(async () => (await state())?.highlight === rowId(3), 'local fallback after native miss', 18000);
  assert.equal((await state()).request, messageIds[3]);
  assert.equal((await diagnostic()).native, 'fallback');
  console.log('PASS: ignored messageId falls back once without reopening the document');

  await open('changed');
  await navigate(3);
  await wait(async () => (await state())?.navigation === 'not-found', 'same ID with changed body is not verified');
  assert.equal((await state()).highlight, null);
  assert.match((await state()).status, /正文與原目錄不符/);
  assert.equal((await diagnostic()).native, 'mismatch');
  await driver.get(optionsUrl);
  assert.deepEqual(await js("return browser.storage.session.get(null).then(values => Object.keys(values).filter(key => key.startsWith('toc-native-jump:')));"), []);
  console.log('PASS: changed body is not highlighted and the one-time handoff is cleared');
} finally {
  await close();
}
