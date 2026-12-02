import { normalizeSettings, validMessage, validSettings, type Settings } from './core';
import { HOSTS, supported } from './config';
import { CacheBroker, conversationContext } from './persistence';
import { NATIVE_JUMP_TTL, validNativeJump, validNativeMessage } from './native-navigation';
const cache = new CacheBroker(browser.storage.local);
const MIGRATION_KEY = 'toc-v033-settings-migrated';
let settingsQueue: Promise<unknown> = Promise.resolve();
let registrationQueue: Promise<unknown> = Promise.resolve();
let nativeQueue: Promise<unknown> = Promise.resolve();
const ports = new Set<browser.runtime.Port>();
async function readSettings(): Promise<Settings> {
  const result = await browser.storage.local.get(['settings', MIGRATION_KEY]);
  const current = normalizeSettings(result.settings);
  if (result[MIGRATION_KEY] !== true || !validSettings(result.settings)) {
    await browser.storage.local.set({ settings: current, [MIGRATION_KEY]: true });
  }
  return current;
}
function settings(): Promise<Settings> {
  const task = settingsQueue.then(readSettings); settingsQueue = task.catch(() => {}); return task;
}
async function update(patch: Partial<Settings>): Promise<Settings> {
  const task = settingsQueue.then(async () => {
    const next = { ...await readSettings(), ...patch }; await browser.storage.local.set({ settings: next }); return next;
  });
  settingsQueue = task.catch(() => {}); return task;
}
function stopPages(): Promise<void> {
  // Notify connected pages before awaiting anything, even after host permission is lost.
  for (const port of ports) { try { port.postMessage({ kind: 'dispose' }); } catch {} }
  // URL-filtered queries lose access when host permission is revoked.
  return browser.tabs.query({}).then(tabs => Promise.all(tabs.map(tab => tab.id === undefined || tab.incognito ? undefined :
    browser.tabs.sendMessage(tab.id, { kind: 'dispose' }, { frameId: 0 }).catch(() => {})))).then(() => {});
}
function syncRegistration(): Promise<void> {
  const task = registrationQueue.then(async () => {
    const granted = await browser.permissions.contains({ origins: HOSTS });
    const s = await settings();
    const registered = await browser.scripting.getRegisteredContentScripts({ ids: ['chatgpt-toc'] });
    if (s.auto && granted && !registered.length) await browser.scripting.registerContentScripts([
      { id: 'chatgpt-toc', matches: HOSTS, js: ['content.js'], css: ['host.css'], runAt: 'document_idle' },
    ]);
    if (s.auto && granted && registered.length && !registered[0].css?.includes('host.css')) await browser.scripting.updateContentScripts([
      { id: 'chatgpt-toc', matches: HOSTS, js: ['content.js'], css: ['host.css'], runAt: 'document_idle' },
    ]);
    if ((!s.auto || !granted) && registered.length) await browser.scripting.unregisterContentScripts({ ids: ['chatgpt-toc'] });
  });
  registrationQueue = task.catch(() => {}); return task;
}
function contentSender(sender: browser.runtime.MessageSender): boolean {
  return sender.id === browser.runtime.id && !!sender.tab && !sender.tab.incognito && sender.frameId === 0 && supported(sender.url);
}
function optionsSender(sender: browser.runtime.MessageSender): boolean {
  return sender.id === browser.runtime.id && !sender.tab?.incognito && sender.url === browser.runtime.getURL('options.html');
}
browser.runtime.onConnect.addListener(port => {
  if (port.name !== 'toc-lifecycle' || !port.sender || !contentSender(port.sender)) { port.disconnect(); return; }
  ports.add(port); port.onDisconnect.addListener(() => { ports.delete(port); });
});
browser.action.onClicked.addListener(async tab => {
  if (tab.id === undefined || tab.incognito || !supported(tab.url)) {
    if (tab.id !== undefined) await browser.action.setTitle({ tabId: tab.id, title: '請在一般視窗的 ChatGPT 對話頁開啟目錄' });
    return;
  }
  try {
    await browser.scripting.insertCSS({ target: { tabId: tab.id }, files: ['host.css'] });
    await browser.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    await browser.action.setBadgeText({ tabId: tab.id, text: '' });
  } catch { await browser.action.setBadgeText({ tabId: tab.id, text: '!'}); }
});
function nativeKey(tabId: number): string { return `toc-native-jump:${tabId}`; }
browser.tabs.onRemoved?.addListener(tabId => { void browser.storage.session.remove(nativeKey(tabId)).catch(() => {}); });
browser.runtime.onMessage.addListener((message: unknown, sender) => {
  if (validNativeMessage(message)) {
    const tabId = sender.tab?.id;
    if (!contentSender(sender) || tabId === undefined) return undefined;
    const context = message.kind === 'native:prepare' ? message.jump.context : message.context;
    if (conversationContext(context) !== context || new URL(sender.url!).origin !== new URL(context).origin) return undefined;
    const task = nativeQueue.then(async () => {
      const tab = await browser.tabs.get(tabId);
      if (tab.incognito || !supported(tab.url) || conversationContext(tab.url!) !== context) return undefined;
      const key = nativeKey(tabId);
      if (message.kind === 'native:prepare') {
        // A manually activated page will not receive an automatic content
        // script after a full navigation when automatic activation is off.
        if (!(await settings()).auto) return false;
        await browser.storage.session.set({ [key]: { jump: message.jump, expires: Date.now() + NATIVE_JUMP_TTL } });
        return true;
      }
      const stored = (await browser.storage.session.get(key))[key];
      if (!stored) return undefined;
      if (!validNativeJump(stored.jump) || stored.expires <= Date.now()) {
        await browser.storage.session.remove(key);
        return undefined;
      }
      if (stored.jump.context !== context) return undefined;
      if (message.kind === 'native:discard') {
        if (stored.jump.requestId === message.requestId) await browser.storage.session.remove(key);
        return undefined;
      }
      if (stored.jump.messageId !== message.messageId) return undefined;
      await browser.storage.session.remove(key);
      return stored.jump;
    });
    nativeQueue = task.catch(() => {});
    return task;
  }
  if (!validMessage(message)) return undefined;
  const page = contentSender(sender), options = optionsSender(sender);
  if (!page && !options) return undefined;
  if (message.kind === 'settings:get') return settings();
  if ((message.kind === 'cache:get' || message.kind === 'cache:clear-page') && page && sender.tab!.id !== undefined) {
    return (async () => {
      // Firefox can retain the original document URL in MessageSender after
      // an SPA route change. Check the live top-level tab before reading.
      let tab: browser.tabs.Tab;
      try { tab = await browser.tabs.get(sender.tab!.id!); } catch { return undefined; }
      if (tab.incognito || !supported(tab.url) || conversationContext(tab.url!) !== message.context ||
        new URL(sender.url!).origin !== new URL(message.context).origin) return undefined;
      if (message.kind === 'cache:clear-page') { await cache.clearPage(message.context); return true; }
      return cache.load(message.context);
    })();
  }
  // A trusted isolated extension script may flush the previous SPA route after
  // the frame URL changed, even when Firefox just woke this event page. Reads
  // remain bound to the current route; external/page scripts cannot use this
  // internal runtime channel. Never accept another origin or private frame.
  if (message.kind === 'cache:set' && page && conversationContext(message.state.context) === message.state.context &&
    new URL(sender.url!).origin === new URL(message.state.context).origin) return cache.save(message.state).then(() => true);
  if (message.kind === 'cache:clear' && options) return cache.clear().then(() => true);
  if (message.kind === 'settings:set' && page) return update({ expanded: message.expanded });
  if (message.kind === 'collection:set' && options) return update({ collectionMinutes: message.minutes,
    ...(message.waitMinutes === undefined ? {} : { collectionWaitMinutes: message.waitMinutes }) });
  if (message.kind === 'options:open' && page) return browser.runtime.openOptionsPage();
  if (message.kind === 'auto:set' && options) return (async () => {
    if (message.enabled && !await browser.permissions.contains({ origins: HOSTS })) return { auto: false, error: 'permission-required' };
    if (!message.enabled) await stopPages();
    const next = await update({ auto: message.enabled }); await syncRegistration(); return next;
  })();
  return undefined;
});
browser.permissions.onRemoved.addListener(permissions => {
  if (!permissions.origins?.some(origin => HOSTS.includes(origin))) return;
  const stopped = stopPages();
  void Promise.all([stopped, syncRegistration()]).catch(() => {});
});
browser.permissions.onAdded.addListener(permissions => {
  if (permissions.origins?.some(origin => HOSTS.includes(origin))) void syncRegistration().catch(() => {});
});
browser.runtime.onInstalled.addListener(() => { void syncRegistration().catch(() => {}); });
browser.runtime.onStartup.addListener(() => { void syncRegistration().catch(() => {}); });
void syncRegistration().catch(() => {});
