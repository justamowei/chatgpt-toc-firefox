import { supported } from './config';
import { conversationContext } from './persistence';

const channel = 'toc-page-batch';
type BatchStatus = 'active' | 'disabled' | 'expired';

// Require an older-page cursor plus either a smaller explicit size or
// the site's default pagination query. Never match our rewritten size.
export function pageRule(tabId: number, context: string, turns: number, id: number): browser.declarativeNetRequest.Rule | null {
  if (!supported(context) || conversationContext(context) !== context ||
      !Number.isInteger(tabId) || tabId < 0 || (turns !== 25 && turns !== 100)) return null;
  const url = new URL(context), conversation = url.pathname.split('/').filter(Boolean).at(-1)!;
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(conversation)) return null;
  const path = (url.origin + '/backend-api/conversations/' + conversation).replace(/\./g, '\\.');
  const size = turns === 100 ? '[1-9][0-9]?' : '(?:[1-9]|1[0-9]|2[0-4])';
  const other = '(?:[^&#]+&)*', cursor = 'before=[^&#]+', count = 'num_turns=' + size;
  const sized = other + '(?:' + cursor + '&' + other + count + '|' + count + '&' + other + cursor + ')(?:&|$)';
  const versions = 'include_has_versions=(?:true|false)';
  const implicit = '(?:' + versions + '&)?' + cursor + '(?:&' + versions + ')?$';
  return { id, condition: {
    tabIds: [tabId], resourceTypes: ['xmlhttprequest'], requestMethods: ['get'],
    initiatorDomains: [url.hostname], isUrlFilterCaseSensitive: true,
    regexFilter: '^' + path + '\\?(?:' + sized + '|' + implicit + ')',
  }, action: { type: 'redirect', redirect: { transform: {
    queryTransform: { addOrReplaceParams: [{ key: 'num_turns', value: String(turns) }] },
  } } } };
}

// A port owns one tab-specific session rule. Never inspect request headers,
// bodies or credentials. The timeout is shorter than event-page idle shutdown.
export function servePageBatch(port: browser.runtime.Port): void {
  if (port.name !== channel) return;
  const sender = port.sender;
  if (!sender || sender.id !== browser.runtime.id || sender.frameId !== 0 || sender.tab?.incognito ||
      sender.tab?.id === undefined || !supported(sender.url)) { port.disconnect(); return; }
  const tabId = sender.tab.id;
  const id = (crypto.getRandomValues(new Uint32Array(1))[0] % 2147483646) + 1;
  let closed = false, installed = false, started = false;
  const remove = async () => {
    if (installed) {
      installed = false;
      await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
    }
  };
  function close() {
    if (closed) return;
    closed = true; clearTimeout(timer);
    void remove().catch(() => {});
    port.disconnect();
  }
  const timer = setTimeout(close, 20000);
  port.onDisconnect.addListener(close);
  port.onMessage.addListener(async message => {
    if (closed || started || !message || typeof message !== 'object' || Object.keys(message).length !== 2 ||
        !('context' in message) || typeof message.context !== 'string' || message.context.length > 2048 ||
        !('turns' in message) || typeof message.turns !== 'number') return close();
    started = true;
    try {
      const tab = await browser.tabs.get(tabId);
      const rule = pageRule(tabId, message.context, message.turns, id);
      if (closed || !rule || tab.incognito || !supported(tab.url) || conversationContext(tab.url!) !== message.context ||
          new URL(sender.url!).origin !== new URL(message.context).origin) return close();
      await browser.declarativeNetRequest.updateSessionRules({ addRules: [rule] });
      installed = true;
      if (closed) await remove();
      else port.postMessage({ active: true });
    } catch { close(); }
  });
}

export function requestPageBatch(context: string, turns: number, signal: AbortSignal,
  status: (state: BatchStatus) => void): Promise<void> {
  return new Promise<void>(resolve => {
    if (signal.aborted) { resolve(); return; }
    const port = browser.runtime.connect({ name: channel });
    let ready = false;
    const release = () => { clearTimeout(timer); port.disconnect(); resolve(); };
    const timer = setTimeout(() => { status('disabled'); release(); }, 700);
    signal.addEventListener('abort', release, { once: true });
    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      signal.removeEventListener('abort', release);
      if (!signal.aborted) status(ready ? 'expired' : 'disabled');
      resolve();
    });
    port.onMessage.addListener(answer => {
      if (answer && 'active' in answer && answer.active === true && !signal.aborted) {
        ready = true; clearTimeout(timer); status('active'); resolve();
      }
    });
    port.postMessage({ context, turns });
  }).catch(() => { status('disabled'); });
}
