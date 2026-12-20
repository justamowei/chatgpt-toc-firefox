import assert from 'node:assert/strict';
import { fixtureSession } from './firefox-session.mjs';

const count = 18;
const { driver, url, optionsUrl, close } = await fixtureSession('artifacts/firefox-background-navigation', {
  handleRequest(_request, response) {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><main data-scroll-root style="height:650px;overflow:auto;overflow-anchor:none">
      <div id="turns" style="position:relative;height:${count * 1000}px"></div></main>
      <script>
      const root = document.querySelector('main'), turns = document.getElementById('turns');
      let first, times = [], started, snapshot, jump = false;
      function render(i) {
        first = i;
        turns.replaceChildren();
        for (let n = first; n <= first + 1; n++) {
          for (const role of ['user', 'assistant']) {
            const turn = document.createElement('section');
            const user = role === 'user';
            turn.dataset.testid = 'conversation-turn-' + (n * 2 + Number(!user));
            turn.dataset.turn = role;
            turn.dataset.turnId = role + '-' + n;
            turn.style.cssText = 'position:absolute;inset-inline:16px;top:' + (n*1000 + (user ? 0 : 80)) + 'px;height:' + (user ? 80 : 920) + 'px';
            const bubble = document.createElement('div');
            bubble.dataset.messageAuthorRole = role;
            bubble.dataset.messageId = role + '-' + n;
            bubble.textContent = 'Local ' + role + ' ' + n;
            turn.append(bubble);
            turns.append(turn);
          }
        }
      }
      root.addEventListener('scroll', event => {
        if (jump) {
          const next = Math.min(${count - 2}, Math.floor((root.scrollTop + 2) / 1000));
          if (first !== next) {
            times.push([Math.round(performance.now()-started), document.hidden, event.isTrusted]);
            render(next);
          }
          return;
        }
        if (window.awaitReveal && !document.hidden && first === 0 && root.scrollTop <= 2) {
          window.awaitReveal = false;
          render(-1);
          return;
        }
        if (first > 0 && Math.abs(root.scrollTop - first*1000) <= 2) {
          times.push([Math.round(performance.now()-started), document.hidden, event.isTrusted]);
          render(first - 1);
        }
      });
      window.resetTail = (canJump = false) => { jump = canJump; render(${count - 2}); root.scrollTop = ${count - 1}000; times = []; };
      window.resetTail();
      window.run = (hidden, selector) => {
        const host = document.getElementById('chatgpt-toc-root');
        const begin = () => { snapshot = null; started = performance.now(); host.shadowRoot.querySelector(selector).click(); };
        const captureOnReturn = () => {
          document.addEventListener('visibilitychange', () => {
            snapshot = { first, times: times.slice(), nav: host.dataset.navigation, top: root.scrollTop };
          }, { once: true });
        };
        if (hidden) document.addEventListener('visibilitychange', () => {
          window.awaitReveal = true; begin();
          captureOnReturn();
        }, { once: true });
        else {
          begin();
          document.addEventListener('visibilitychange', captureOnReturn, { once: true });
        }
      };
      window.summary = () => snapshot || { first, times, top: root.scrollTop };
      </script>`);
    return true;
  },
});
const js = (code, ...args) => driver.executeScript(code, ...args);
const panel = code => js("const host = document.getElementById('chatgpt-toc-root'), shadow = host?.shadowRoot; " + code);
try {
  await driver.get(optionsUrl);
  await driver.wait(() => js("return browser.scripting.getRegisteredContentScripts({ids:['chatgpt-toc']}).then(entries => entries.length === 1);"), 10000);
  const other = await driver.getWindowHandle();
  await driver.switchTo().newWindow('tab');
  const chat = await driver.getWindowHandle();
  for (const hidden of [false, true]) {
    await driver.get(url + '-' + hidden);
    await driver.wait(() => panel('return !!shadow'), 10000);
    await panel("const t = shadow.querySelector('.toggle'); if (t.getAttribute('aria-expanded') !== 'true') t.click();");
    await driver.wait(() => panel("return shadow.querySelectorAll('#toc-list [data-entry-id]').length === 2"), 5000);
    // Exercise a mature document under Firefox’s default inactive-tab policy.
    if (hidden) await driver.sleep(31000);
    await js("window.run(arguments[0], '#toc-earlier')", hidden);
    if (hidden) {
      await driver.switchTo().window(other);
      await driver.sleep(process.env.TOC_FULL_WAIT ? 68000 : 5500);
      await driver.switchTo().window(chat);
    } else await driver.wait(() => js('return window.summary().top === 0'), 6000);
    const result = await js('return window.summary()');
    console.log({ hidden, ...result });
    assert.equal(result.top, 0);
    assert.equal(result.first, 0);
    assert.equal(result.times.length, count - 2);
    assert.ok(result.times.every(([, inBackground, trusted]) => inBackground === hidden && (hidden || trusted)));
    await driver.wait(() => panel("return shadow.querySelectorAll('#toc-list [data-entry-id]').length === " + count), 2000);
    if (hidden) {
      await driver.wait(() => js("return !window.awaitReveal"), 3500);
      await driver.wait(() => panel("return !!shadow.querySelector('[data-entry-id=user--1]')"), 2000);
      assert.equal(await js("return document.querySelector('main').scrollTop"), 0);
    }
    await panel("shadow.querySelector('#toc-stop').click()");
  }
  await js('window.resetTail(true)');
  await driver.wait(() => panel("return !!shadow.querySelector('[data-entry-id=user-3]')"), 2000);
  await js("window.run(true, '[data-entry-id=user-3]')");
  await driver.switchTo().window(other);
  await driver.sleep(4500);
  await driver.switchTo().window(chat);
  const jump = await js('return window.summary()');
  console.log(JSON.stringify({ jump }));
  assert.equal(jump.nav, 'located');
  assert.equal(jump.first, 3);
  assert.ok(jump.times.length && jump.times.every(([, hidden]) => hidden));
  const timings = await panel("shadow.querySelector('#toc-diagnose').click(); return JSON.parse(shadow.querySelector('#toc-diagnosis').textContent).navigation.timings");
  assert.ok(timings.at(-1).hidden && timings.at(-1).outcome === 'stable');

  // Switch while the target is settling. The visible timer and the hidden
  // wake-up must never advance the same step twice.
  await js("window.run(false, '[data-entry-id=user-12]')");
  await driver.wait(() => js("return window.summary().first === 12"), 3000);
  await driver.switchTo().window(other);
  await driver.sleep(2300);
  await driver.switchTo().window(chat);
  const continued = await js('return window.summary()');
  assert.equal(continued.nav, 'located');
  assert.equal(continued.top, 12000);
  assert.equal(await panel("shadow.querySelector('#toc-diagnose').click(); return JSON.parse(shadow.querySelector('#toc-diagnosis').textContent).navigation.timings.filter(t => t.method === 'align' && t.hidden).length"), 1);

  // Cancel during a hidden wait. A late reply must not overwrite a manual move.
  await js(`
    document.addEventListener('visibilitychange', () => {
      const s = document.getElementById('chatgpt-toc-root').shadowRoot;
      document.querySelector('main').addEventListener('scroll', () => {
        s.querySelector('#toc-stop').click();
        document.querySelector('main').scrollTop = 8100;
      }, { once: true });
      s.querySelector('[data-entry-id=user-5]').click();
    }, { once: true });
  `);
  await driver.switchTo().window(other);
  await driver.sleep(1800);
  await driver.switchTo().window(chat);
  assert.equal(await js("return document.querySelector('main').scrollTop"), 8100);
  assert.equal(await panel("return host.dataset.navigation"), 'cancelled');
  console.log('PASS: collection, jump, tab switch during alignment and cancellation');
} finally { await close(); }
