import assert from 'node:assert/strict';
import { fixtureSession } from './firefox-session.mjs';

const count = 84;
const messageIds = Array.from({ length: count }, (_, i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0'));
const { driver, url, optionsUrl, close } = await fixtureSession('artifacts/firefox-native-navigation', {
  handleRequest(request, response) {
    const address = new URL(request.url, 'http://localhost');
    const mode = address.pathname.split('/').at(-1);

    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><meta charset="utf-8"><main style="height:550px;overflow:auto;overflow-anchor:none">
      <div style="position:relative;height:${count * 1000}px"></div></main>
      <form><textarea id="prompt-textarea">${mode === 'draft' ? 'Unsent synthetic draft' : ''}</textarea></form>
      <script>
      const ids = ${JSON.stringify(messageIds)}, root = document.querySelector('main'), turns = root.firstElementChild;
      const mode = ${JSON.stringify(mode)};
      const initial = mode === 'short-down' ? 0 : ids.length - 1;
      const nodes = new Map();
      window.landings = [];
      if (mode === 'near') root.style.height = '1051px';
      const y = i => mode === 'short-down' && i >= 24 && i <= 36 ? 33500 + (i - 32) * 400 :
        mode === 'short' && i >= 28 && i <= 40 ? 30300 + (i - 32) * 400 :
        mode === 'multi' && i < 80 ? Math.round(12.5 * i * i) :
        mode === 'near' && i < 70 ? i * 960 : mode === 'resize' && i < 70 ? i * 800 : i * 1000;
      function mount(rank) {
        if (mode === 'resize' && rank < 80) turns.style.height = '97000px';
        const wanted = new Set([ids.length - 1]);
        for (let i = Math.max(0, rank - (mode === 'near' ? 0 : 1)); i <= Math.min(ids.length - 1, rank + 1); i++) wanted.add(i);
        for (const [i, node] of nodes) if (!wanted.has(i)) { node.remove(); nodes.delete(i); }
        for (const i of [...wanted].sort((a,b) => a-b)) {
          if (nodes.has(i)) continue;
          const section = document.createElement('section');
          section.dataset.turnKey = ids[i];
          section.style.cssText = 'position:absolute;inset-inline:16px;top:' + y(i) + 'px;height:' + (y(i + 1) - y(i)) + 'px';
          const bubble = document.createElement('div');
          bubble.dataset.userMessageBubble = '';
          bubble.style.height = '60px';
          bubble.textContent = 'Local prompt ' + i + (mode === 'changed' && i === 3 ? ' changed' : '');
          section.append(bubble);
          const after = [...nodes.keys()].filter(key => key > i).sort((a,b) => a-b)[0];
          turns.insertBefore(section, nodes.get(after) ?? null);
          nodes.set(i, section);
        }
      }
      mount(initial);
      root.scrollTop = initial * 1000;
      root.addEventListener('scroll', () => {
        const rank = ids.findLastIndex((_, i) => y(i) <= root.scrollTop + 2);
        mount(rank);
        if (rank !== initial) window.landings.push([rank, Math.round(performance.now())]);
        if (mode === 'evict' && rank === 3 && !window.evicted) {
          window.evicted = true;
          setTimeout(() => { root.scrollTop = y(68); }, 180);
        }
      });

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
  const records = ['native', 'draft', 'resize', 'changed', 'near', 'evict', 'multi', 'short', 'short-down'].map(mode => ({
    touched: 1, state: {
      version: 1, context: page(mode), branch: null, entries,
      segments: [{ ids: entries.map(entry => entry.id), ordered: true }], quarantine: [], limitReason: null,
    },
  }));
  await js("return browser.storage.local.set({'toc-index-v1': {version: 1, records: arguments[0]}});", records);

  for (const [mode, target] of [['short-down', 32], ['short', 32], ['near', 24], ['evict', 3], ['multi', 32]]) {
    await open(mode);
    await js('window.landings = []');
    await navigate(target);
    await wait(async () => (await state())?.highlight === rowId(target), mode + ' exact landing');
    const landings = await js('return window.landings');
    const pauses = landings.slice(1).map(([,time], i) => time - landings[i][1]);
    const { timings } = await diagnostic();
    console.log(mode, landings, pauses, timings);
    if (mode === 'short-down') assert.ok(landings.every(([rank]) => rank <= target), 'must not overshoot downward');
    if (mode === 'short') assert.ok(landings.every(([rank]) => rank >= target), 'nearby short answers must not be skipped');
    assert.ok(pauses.length && Math.max(...pauses) < 700);
    assert.equal(timings.at(-1).outcome, 'stable');
    if (mode === 'multi') {
      assert.equal(timings.filter(t => t.method === 'rank-jump').length, 4);
      assert.ok(landings.every(([rank], i) => !i || rank <= landings[i-1][0]));
    }
    if (mode === 'evict') assert.equal(timings.filter(t => t.outcome === 'evicted').length, 1);
    assert.equal(landings.at(-1)[0], target);
  }
  await open('native');
  const panel = () => js("return document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('#toc-list').scrollTop");
  await js("document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('#toc-list').scrollTop = 2600; window.sameDocument = true;");
  const before = await panel(), start = Date.now();
  assert.ok(before > 0);
  await navigate(3);
  await wait(async () => (await state())?.highlight === rowId(3), 'in-page jump');
  const landed = await state();
  assert.equal(landed.request, null);
  assert.equal(await js("return window.sameDocument"), true);
  assert.equal(await panel(), before);
  console.log('84 prompts, 83 -> 3, ms', Date.now()-start, (await diagnostic()).load.steps);
  assert.equal(landed.urlHasMessageId, false);
  assert.equal(landed.progress, '');
  assert.ok((await diagnostic()).load.steps <= 2);
  await click('#toc-back');
  await wait(async () => (await state())?.restored === 'true', 'return position in page');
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
  console.log('PASS: distant jump preserves the document, verifies the prompt and preserves return position');
  console.log('PASS: collapsing keeps the direction visible until the mounted jump finishes');

  await open('draft');
  assert.equal(await js('return document.querySelector(`[data-turn-key="${arguments[0]}"]`) === null;', messageIds[70]), true);
  await click('.toggle');
  await click(`.mark[data-entry-id="${rowId(70)}"]`);
  await wait(async () => (await state())?.highlight === rowId(70), 'unmounted compact marker uses verified local navigation');
  assert.equal((await state()).request, null);
  assert.equal(await js("return document.getElementById('prompt-textarea').value;"), 'Unsent synthetic draft');
  console.log('PASS: the collapsed rail locates an unmounted cached prompt and preserves the draft');

  await open('resize');
  await navigate(32);
  await wait(async () => (await state())?.highlight === rowId(32), 'resize jump');
  assert.equal((await state()).request, null);
  const resize = await diagnostic();
  assert.equal(resize.load.steps, 2);
  console.log('resize', resize.load.steps, resize.lastAttempt.method);
  await open('changed');
  await navigate(3);
  await wait(async () => (await state())?.status.includes('已變更'), 'same ID with changed body is not verified');
  assert.equal((await state()).highlight, null);
  console.log('PASS: changed body is not highlighted');
} finally {
  await close();
}
