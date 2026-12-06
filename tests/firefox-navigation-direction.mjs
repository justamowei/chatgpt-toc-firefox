import assert from 'node:assert/strict';
import { fixtureSession } from './firefox-session.mjs';

const { driver, url, optionsUrl, close } = await fixtureSession('artifacts/firefox-navigation-direction', {
  handleRequest(_request, response) {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><main data-scroll-root style="height:650px;overflow:auto;overflow-anchor:none">
      <div id="turns" style="position:relative;height:22000px"></div>
    </main><script>
      const root = document.querySelector('main'), turns = document.querySelector('#turns');
      const trace = [];
      function render(includeReadingPrompt, includeTarget = false) {
        const shown = [[4, 'assistant'], [6, 'user'], [20, 'user']];
        if (includeReadingPrompt) shown.unshift([4, 'user']);
        if (includeTarget) shown.splice(shown.length - 2, 0, [5, 'user'], [5, 'assistant']);
        turns.innerHTML = shown.map(([i, role]) => {
          const answer = role === 'assistant', top = i * 1000 + (answer ? 80 : 0);
          return '<section data-testid="conversation-turn-' + (i * 2 + Number(answer)) + '" data-turn="' + role +
            '" style="position:absolute;inset-inline:16px;top:' + top + 'px;height:' + (answer ? 920 : 80) +
            'px"><div data-message-author-role="' + role + '" data-message-id="' + (answer ? 'answer-' : 'prompt-') + i +
            '" style="height:100%">' + (answer ? 'Answer ' : 'Question ') + i + '</div></section>';
        }).join('');
      }
      let reading = false;
      render(true);
      root.scrollTop = 4000;
      root.addEventListener('scroll', () => {
        trace.push(root.scrollTop);
        if (reading && root.scrollTop !== 4400) render(root.scrollTop < 4400, root.scrollTop >= 4600 && root.scrollTop < 6000);
      });
      window.readLongAnswer = () => { reading = true; render(false); root.scrollTop = 4400; };
      window.scrollTrace = trace;
    </script>`);
    return true;
  },
});
const js = (code, ...args) => driver.executeScript(code, ...args);
const wait = (condition, message) => driver.wait(condition, 15000, message);
const ids = Array.from({ length: 22 }, (_, i) => 'prompt-' + i);
const entries = ids.map((id, i) => ({ id, stable: true, text: 'Question ' + i }));
const state = { version: 1, context: url, branch: null, entries,
  segments: [{ ids, ordered: true }], quarantine: [], limitReason: null };

try {
  await driver.get(optionsUrl);
  await wait(() => js("return browser.scripting.getRegisteredContentScripts({ids:['chatgpt-toc']}).then(entries => entries.length === 1);"), 'fixture registration');
  await js("return browser.storage.local.set({'toc-index-v1': {version: 1, records: [{touched: 1, state: arguments[0]}]}});", state);
  await driver.get(url);
  await wait(() => js("return !!document.getElementById('chatgpt-toc-root');"), 'extension panel');
  await js("const toggle = document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('.toggle'); if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();");
  const button = "document.getElementById('chatgpt-toc-root').shadowRoot.querySelector('#toc-list [data-entry-id=prompt-5]')";
  await wait(() => js(`return !!${button} && !${button}.disabled;`), 'restored target below the current answer');
  await js('window.readLongAnswer();');
  await wait(() => js("return window.scrollTrace.at(-1) === 4400 && !document.querySelector('[data-message-id=prompt-4]');"), 'reading the answer with its prompt now unmounted');
  await js(`window.scrollTrace.length = 0; ${button}.click();`);
  await wait(() => js('return window.scrollTrace.length > 0;'), 'first navigation move');
  const first = await js('return window.scrollTrace[0];');
  assert.ok(first > 4400, `the first move must be down toward question 5, got ${first}`);
  await wait(() => js("return document.getElementById('chatgpt-toc-root').dataset.navigation === 'located';"), 'located question 5');
  const trace = await js('return window.scrollTrace.slice();');
  assert.ok(trace.every(top => top >= 4398), `the search should not go above its starting point: ${trace}`);
  assert.equal(await js("return document.querySelector('[data-chatgpt-toc-highlight]')?.dataset.messageId;"), 'prompt-5');
  console.log('PASS: the first scroll from a long answer is down to the requested prompt, even with later prompts already mounted.');
} finally {
  await close();
}
