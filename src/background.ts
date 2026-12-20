import { jumpInPage } from './native-navigation';
import { normalizeSettings, validMessage, validSettings, type Settings, type WindowReturn } from './core';
import { HOSTS, supported } from './config';
import { CacheBroker, conversationContext } from './persistence';
const cache = new CacheBroker(browser.storage.local);
const MIGRATION_KEY = 'toc-v033-settings-migrated';
let settingsQueue: Promise<unknown> = Promise.resolve();
let registrationQueue: Promise<unknown> = Promise.resolve();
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
// The content script holds the return address through event-page suspension.
// A request can move only its own top-level tab, never an arbitrary tab ID.
function bounds(w: browser.windows.Window): number[] {
  return [w.left!, w.top!, w.width!, w.height!];
}
async function separateTab(id: number, context: string, offset: number) {
  const tab = await browser.tabs.get(id);
  if (tab.windowId === undefined || tab.index === undefined || tab.incognito || tab.pinned || !tab.url || conversationContext(tab.url) !== context) return null;
  const source = await browser.windows.get(tab.windowId, { populate: true });
  if (source.type !== 'normal' || source.incognito || !source.tabs?.some(t => t.id !== id && !t.hidden)) return null;
  const current = await browser.tabs.get(id);
  if (current.windowId !== tab.windowId || current.pinned || !current.url || conversationContext(current.url) !== context) return null;
  if (source.state === 'maximized') offset = 0;
  const separate = await browser.windows.create({
    tabId: id, type: 'normal', width: source.width, height: source.height,
    left: (source.left ?? 0) + offset, top: source.top,
  });
  if (separate.id === undefined) return null;
  const address: WindowReturn = { origin: tab.windowId, separate: separate.id, index: current.index };
  // Leave a visible strip without reflowing the conversation. Never resize
  // a fullscreen window or change focus again when the user switches away.
  if (!offset && source.focused && (source.state === 'normal' || source.state === 'maximized') &&
      bounds(source).every(Number.isSafeInteger) && source.width! >= 920) {
    const maximized = source.state === 'maximized';
    try {
      if (maximized) await browser.windows.update(tab.windowId, { state: 'normal' });
      const work = await browser.windows.update(tab.windowId, {
        left: source.left, top: source.top, width: source.width! - 200, height: source.height,
      });
      address.layout = [...bounds(source), ...bounds(work), Number(maximized)];
    } catch {
      if (maximized) await browser.windows.update(tab.windowId, { state: 'maximized' }).catch(() => {});
    }
  }
  if (source.focused) await browser.windows.update(tab.windowId, { focused: true }).catch(() => {});
  return address;
}

async function returnTab(id: number, address: WindowReturn) {
  const { origin, separate, index } = address;
  const source = await browser.windows.get(origin);
  if (source.incognito || source.type !== 'normal' || origin === separate) return false;
  const detached = await browser.windows.get(separate, { populate: true });
  const tab = await browser.tabs.get(id);
  // Respect manual moves and windows the user has repurposed.
  if (detached.tabs?.length !== 1 || detached.tabs[0].id !== id || tab.windowId !== separate ||
      tab.incognito || tab.pinned || !supported(tab.url)) return false;
  const layout = address.layout;
  if (layout && source.state === 'normal' && bounds(source).every((v, i) => v === layout[i + 4])) {
    const [left, top, width, height] = layout;
    await browser.windows.update(origin, layout[8] ? { state: 'maximized' } : { left, top, width, height }).catch(() => {});
  }
  await browser.tabs.move(id, { windowId: origin, index });
  if (detached.focused) await browser.tabs.update(id, { active: true }).catch(() => {});
  return true;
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
browser.runtime.onMessage.addListener((message: unknown, sender) => {
  if (!validMessage(message)) return undefined;
  const page = contentSender(sender), options = optionsSender(sender);
  if (!page && !options) return undefined;
  if (page && sender.tab!.id !== undefined) {
    if (message.kind === 'navigation:turn') {
      const tabId = sender.tab!.id;
      return browser.tabs.get(tabId).then(async tab => {
        // The sender URL can predate a same-document conversation change.
        if (tab.incognito || !tab.url || conversationContext(tab.url) !== message.context) return 'tab-mismatch';
        const results = await browser.scripting.executeScript({
          target: { tabId, frameIds: [0] }, world: 'MAIN',
          func: jumpInPage, args: [message.context, message.messageId, message.ticket],
        });
        const value = results[0]?.result;
        return typeof value === 'string' && ['key','message','direct','missing','ambiguous','no-fiber','no-current-root','no-conversation','no-entries','no-controller','scan-limit','failed'].includes(value)
          ? value : 'failed';
      }).catch(() => 'failed');
    }
    if (message.kind === 'collection:separate') return separateTab(sender.tab!.id, message.context, message.offset).catch(() => null);
    if (message.kind === 'collection:return') return returnTab(sender.tab!.id, message).catch(() => false);
  }
  if (message.kind === 'navigation:wait' && page) return new Promise<boolean>(resolve => setTimeout(() => resolve(true), message.ms));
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
