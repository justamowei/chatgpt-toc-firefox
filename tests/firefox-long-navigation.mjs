import assert from 'node:assert/strict';
import { fixtureSession } from './firefox-session.mjs';

const count = 84;
const expected = Array.from({ length: count }, (_, i) => 'prompt-' + i);
const baseline = process.env.TOC_LONG_NAV_BASELINE === '1';
const { driver, url, optionsUrl, close } = await fixtureSession('artifacts/firefox-long-navigation', {
  handleRequest(request, response) {
    const mode = new URL(request.url, 'http://localhost').pathname.split('/').at(-1);
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><meta charset="utf-8"><main data-scroll-root
      style="height:650px;overflow:auto;overflow-anchor:none"><div id="turns" style="position:relative"></div></main>
      <script>
      const count = ${count}, mode = ${JSON.stringify(mode)}, root = document.querySelector('main'), turns = document.getElementById('turns');
      const anchorMode = mode === 'long-anchor', rankMode = mode === 'long-rank', shiftedMode = mode === 'long-rank-shift';
      const tops = [], heights = [];
      const scrolls = [];
      let start = count - 2, pending = null, byPosition = anchorMode || rankMode || shiftedMode, mountedWindows = 0;
      function layout(extra = 0) {
        let total = 0;
        for (let i = 0; i < count; i++) {
          tops[i] = total; heights[i] = 1000 + (i === 45 ? extra : 0); total += heights[i];
        }
        turns.style.height = total + 'px';
      }
      function render() {
        turns.replaceChildren();
        for (let i = start; i <= start + 1; i++) {
          for (const [role, offset, height] of [['user', 0, 80], ['assistant', 80, heights[i] - 80]]) {
            const turn = document.createElement('section');
            turn.dataset.testid = 'conversation-turn-' + (i * 2 + Number(role === 'assistant'));
            turn.dataset.turn = role;
            turn.dataset.turnId = role + '-' + i;
            turn.style.cssText = 'position:absolute;inset-inline:16px;top:' + (tops[i] + offset) + 'px;height:' + height + 'px';
            const bubble = document.createElement('div');
            bubble.dataset.messageAuthorRole = role;
            bubble.dataset.messageId = (role === 'user' ? 'prompt-' : 'answer-') + i;
            bubble.textContent = (role === 'user' ? 'Local prompt ' : 'Local answer ') + i;
            bubble.style.height = '70px';
            turn.append(bubble);
            turns.append(turn);
          }
        }
        if (anchorMode && !(start <= 22 && 22 <= start + 1)) {
          const shell = document.createElement('section');
          shell.dataset.messageId = 'prompt-22';
          shell.dataset.turn = 'user';
          shell.style.cssText = 'position:absolute;inset-inline:16px;top:' + tops[22] + 'px;height:80px';
          const duplicate = shell.cloneNode();
          duplicate.hidden = true;
          turns.append(duplicate, shell);
        }
        mountedWindows++;
      }
      root.addEventListener('scroll', () => {
        scrolls.push(root.scrollTop);
        let next = start;
        if (byPosition) {
          const rank = tops.findLastIndex(top => top <= root.scrollTop + 2);
          next = Math.min(count - 2, Math.max(0, rank - 1));
        } else if (Math.abs(root.scrollTop - tops[start]) <= 2) {
          next = Math.max(0, start - 1);
        }
        if (pending || next === start) return;
        pending = setTimeout(() => { pending = null; start = next; render(); }, 90);
      });
      window.testTail = (layoutShift = 0, mountByPosition = true) => {
        clearTimeout(pending);
        pending = null;
        byPosition = mountByPosition;
        layout(layoutShift);
        start = count - 2;
        render();
        root.scrollTop = tops.at(-1);
      };
      window.fixtureStats = () => ({ top: root.scrollTop, mountedWindows });
      window.scrollTrace = () => scrolls.slice();
      layout(anchorMode || shiftedMode ? 30000 : 0); render(); root.scrollTop = tops.at(-1);
      </script>`);
    return true;
  },
});
const js = (code, ...args) => driver.executeScript(code, ...args);
const wait = (check, message, ms = 10000) => driver.wait(check, ms, message, 100);
const page = suffix => url.replace('/synthetic', '/long-' + suffix);
const state = () => js(`
  const host = document.getElementById('chatgpt-toc-root');
  if (!host) return null;
  const shadow = host.shadowRoot;
  return {
    nav: host.dataset.navigation,
    stop: shadow.querySelector('#toc-stop').textContent,
    status: shadow.querySelector('#toc-status').textContent,
    ids: [...shadow.querySelectorAll('#toc-list [data-entry-id]')].map(row => row.dataset.entryId),
    highlight: document.querySelector('[data-chatgpt-toc-highlight]')?.dataset.messageId,
    ...window.fixtureStats(),
  };
`);
const click = selector => js("document.getElementById('chatgpt-toc-root').shadowRoot.querySelector(arguments[0]).click();", selector);
const diagnostic = async () => {
  await click('#toc-diagnose');
  return js("return JSON.parse(document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('#toc-diagnosis').textContent);");
};
async function open(suffix) {
  await driver.get(page(suffix));
  await wait(() => state(), 'extension panel');
  await js("const toggle = document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('.toggle'); if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();");
}
async function locate(id, progress) {
  const started = Date.now();
  await click(`#toc-list [data-entry-id="${id}"]`);
  if (progress) await wait(async () => progress.test((await state()).status), 'visible navigation progress');
  await wait(async () => ['located', 'timed-out', 'not-found', 'unsupported'].includes((await state())?.nav), 'navigation result', 65000);
  return { elapsedMs: Date.now() - started, ...(await state()) };
}

try {
  await driver.get(optionsUrl);
  await wait(() => js("return browser.scripting.getRegisteredContentScripts({ids:['chatgpt-toc']}).then(entries => entries.length === 1);"), 'fixture registration');
  const entries = expected.map((id, i) => ({ id, stable: true, text: 'Local prompt ' + i }));
  const cachedStates = ['cache', 'anchor', 'rank', 'rank-shift'].map(suffix => ({
    version: 1, context: page(suffix), branch: null, entries,
    segments: [{ ids: expected, ordered: true }], quarantine: [], limitReason: null,
  }));
  await js("return browser.storage.local.set({'toc-index-v1': {version: 1, records: arguments[0].map(state => ({touched: 1, state}))}});", cachedStates);
  await open('collect');
  await wait(async () => (await state()).ids.length === 2, 'cold directory');
  const started = Date.now();
  await click('#toc-earlier');
  if (!baseline) await wait(async () => /^↑ 正在往上收集/.test((await state()).status), 'upward collection progress');
  await wait(async () => { const s = await state(); return s.nav === 'loading' && s.ids.length === count && s.top === 0; }, 'all prompts collected', 65000);
  const collected = await state();
  assert.deepEqual(collected.ids, expected);
  console.log(JSON.stringify({ phase: 'collect', prompts: count, elapsedMs: Date.now() - started, windows: collected.mountedWindows }));
  if (!baseline) await wait(async () => (await state()).stop === '結束等待', 'explicit end of head wait');
  await click('#toc-stop');
  if (!baseline) assert.match((await state()).status, /保留本頁已收錄的 84 則/);

  await js('window.testTail();');
  if (!baseline) {
    await wait(async () => (await state()).top === 83000, 'tail before resuming');
    const resumeStart = Date.now();
    await click('#toc-earlier');
    await wait(async () => (await state()).top === 0, 'resume through already collected prompts');
    const resumed = (await diagnostic()).navigation;
    assert.ok(resumed.timings.some(t => t.outcome === 'resumed'));
    assert.ok(resumed.load.steps <= 5);
    assert.deepEqual((await state()).ids, expected);
    console.log(JSON.stringify({ phase: 'resume', elapsedMs: Date.now() - resumeStart, steps: resumed.load.steps }));
    await click('#toc-stop');
    await js('window.testTail();');
  }
  const warm = await locate('prompt-3');
  if (!baseline) {
    assert.equal(warm.highlight, 'prompt-3', warm.status);
    const report = await diagnostic();
    assert.equal(report.navigation.lastAttempt.method, 'measured-jump');
    assert.equal(report.navigation.load.steps, 1);
  }
  console.log(JSON.stringify({ phase: 'measured', elapsedMs: warm.elapsedMs, state: warm.nav, highlight: warm.highlight }));

  if (!baseline) {
    await js('window.testTail(3000);');
    const shifted = await locate('prompt-3');
    assert.equal(shifted.highlight, 'prompt-3', shifted.status);
    const report = await diagnostic();
    assert.ok(report.navigation.load.steps > 1, 'shifted layout requires a verified fallback');
    console.log(JSON.stringify({ phase: 'shifted', elapsedMs: shifted.elapsedMs, steps: report.navigation.load.steps, highlight: shifted.highlight }));

    await js('window.testTail(0, false);');
    await wait(async () => (await state()).top === 83000, 'tail after restoring the original layout');
    const previousScrolls = await js('return window.scrollTrace().length;');
    const edgeOnly = await locate('prompt-60', /^↑ 正在往上搜尋/);
    assert.equal(edgeOnly.highlight, 'prompt-60', edgeOnly.status);
    const traced = (await js('return window.scrollTrace();')).slice(previousScrolls);
    const probe = traced.findIndex(top => Math.abs(top - 60000) <= 2);
    assert.ok(probe >= 0 && traced.slice(probe + 1).includes(82000),
      'an unsupported probe resumes from the original mounted edge: ' + JSON.stringify(traced.slice(0, 8)));
    console.log(JSON.stringify({ phase: 'edge-fallback', elapsedMs: edgeOnly.elapsedMs, highlight: edgeOnly.highlight }));
  }

  await open('cache');
  await wait(async () => (await state()).ids.length === count, 'directory restored without old geometry');
  const cold = await locate('prompt-3');
  console.log(JSON.stringify({ phase: 'cold', elapsedMs: cold.elapsedMs, state: cold.nav, windows: cold.mountedWindows, status: cold.status }));
  if (baseline) {
    assert.equal(cold.nav, 'timed-out');
    assert.match(cold.status, /步數上限/);
  } else {
    assert.equal(cold.highlight, 'prompt-3', cold.status);
    const report = await diagnostic();
    assert.ok(report.navigation.load.steps > 60);
    assert.equal(report.navigation.stopReason, 'located');
    for (const [mode, id, method, steps] of [
      ['anchor', 'prompt-22', 'message-anchor', 1],
      ['rank', 'prompt-3', 'rank-jump', 1],
      ['rank-shift', 'prompt-22', 'rank-jump', 2],
    ]) {
      await open(mode);
      await wait(async () => (await state()).ids.length === count, 'cold ' + mode + ' cache restored');
      const targetMounted = await js("return [...document.querySelectorAll('[data-message-author-role=user]')].some(node => node.dataset.messageId === arguments[0]);", id);
      assert.equal(targetMounted, false);
      const result = await locate(id);
      assert.equal(result.highlight, id, result.status);
      const attempt = (await diagnostic()).navigation;
      assert.equal(attempt.lastAttempt.method, method);
      assert.equal(attempt.load.steps, steps);
      console.log(JSON.stringify({ phase: mode, elapsedMs: result.elapsedMs, steps, highlight: id }));
    }
  }
} finally {
  await close();
}
