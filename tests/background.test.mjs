import test from 'node:test';
import assert from 'node:assert/strict';
import { transform } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
await mkdir('artifacts/background', { recursive: true });
for (const name of ['core', 'config', 'persistence', 'native-navigation', 'background']) {
  const result = await transform(await readFile(`src/${name}.ts`, 'utf8'), {
    loader: 'ts', format: 'esm', target: 'es2022', define: { __FIXTURE__: 'false', __REVISION__: '"mock"' },
  });
  await writeFile(`artifacts/background/${name}.mjs`, result.code.replace(/from "\.\/(core|config|persistence|native-navigation)"/g, 'from "./$1.mjs"'));
}
const { IndexStore } = await import('../artifacts/background/core.mjs');
const { CACHE_KEY } = await import('../artifacts/background/persistence.mjs');
const migration = 'toc-v033-settings-migrated';
const event = () => { const listeners = []; return { listeners, addListener: listener => { listeners.push(listener); }, emit: (...args) => listeners.map(listener => listener(...args)) }; };
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
let serial = 0;
async function setup(initial = {}, granted = true) {
  const values = structuredClone(initial), writes = [], calls = [], registered = [];
  let currentTab = { id: 1, url: 'https://chatgpt.com/c/a', incognito: false };
  const mock = {
    storage: { local: {
      get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, structuredClone(values[key])])),
      set: async patch => { writes.push(structuredClone(patch)); Object.assign(values, structuredClone(patch)); },
      remove: async keys => { for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]; },
    } },
    runtime: { id: 'extension-id', getURL: file => `moz-extension://mock/${file}`, onConnect: event(), onMessage: event(), onInstalled: event(), onStartup: event(), openOptionsPage: async () => {} },
    permissions: { contains: async () => granted, request: async () => { calls.push('request'); return true; }, remove: async () => { calls.push('remove-permission'); return true; }, onRemoved: event(), onAdded: event() },
    scripting: {
      getRegisteredContentScripts: async () => structuredClone(registered),
      registerContentScripts: async scripts => { calls.push('register'); registered.push(...structuredClone(scripts)); },
      updateContentScripts: async scripts => { calls.push('update'); registered.splice(0, registered.length, ...structuredClone(scripts)); },
      unregisterContentScripts: async () => { calls.push('unregister'); registered.length = 0; },
      insertCSS: async () => {}, executeScript: async () => {},
    },
    tabs: { onRemoved: event(), query: async () => [{ id: 1 }, { id: 2, incognito: true }],
      get: async id => { if (!currentTab || currentTab.id !== id) throw new Error('Tab unavailable'); return structuredClone(currentTab); },
      sendMessage: async id => { calls.push(`dispose:${id}`); } },
    action: { onClicked: event(), setTitle: async () => {}, setBadgeText: async () => {} },
  };
  globalThis.browser = mock;
  await import(`../artifacts/background/background.mjs?instance=${++serial}`); await settle();
  const options = { id: mock.runtime.id, url: mock.runtime.getURL('options.html') };
  const page = { id: mock.runtime.id, url: 'https://chatgpt.com/c/a', tab: { id: 1 }, frameId: 0 };
  const send = (message, sender = page) => mock.runtime.onMessage.listeners[0](message, sender);
  return { mock, values, writes, calls, registered, options, page, send, grant: value => { granted = value; }, setTab: value => { currentTab = value; } };
}
const state = context => { const store = new IndexStore(); store.merge({ context, branch: 'branch', entries: [{ id: 'a', text: 'local prompt', stable: true }] }); return store.exportState(); };

test('navigation wake-ups only accept bounded delays from supported top-level content scripts', async () => {
  const { send, page, options } = await setup();
  const wait = { kind: 'navigation:wait', ms: 16 };
  assert.equal(await send(wait), true);
  for (const ms of [0, 15, 16.5, 241, NaN, '80']) assert.equal(send({ ...wait, ms }), undefined);
  assert.equal(send({ ...wait, context: page.url }), undefined);
  for (const sender of [options, { ...page, frameId: 1 }, { ...page, tab: { incognito: true } },
    { ...page, id: 'different' }, { ...page, url: 'https://example.org/' }]) {
    assert.equal(send(wait, sender), undefined);
  }
});

test('manifest requires ChatGPT host permission and fresh install auto-registers without requesting in background', async () => {
  const manifest = JSON.parse(await readFile('manifests/firefox.json', 'utf8'));
  assert.deepEqual(manifest.host_permissions, ['https://chatgpt.com/*']); assert.equal(manifest.optional_host_permissions, undefined);
  const app = await setup(); assert.equal(app.values.settings.auto, true); assert.equal(app.values[migration], true);
  assert.equal(app.registered.length, 1); assert.deepEqual(app.registered[0].matches, ['https://chatgpt.com/*']);
  assert.equal(app.calls.includes('request'), false);
});

test('v033 migration preserves old auto=false and expanded, adds ten minutes once and survives restarts', async () => {
  const first = await setup({ settings: { auto: false, expanded: true } });
  assert.deepEqual(await first.send({ kind: 'settings:get' }), { auto: false, expanded: true, collectionMinutes: 10, collectionWaitMinutes: 1 });
  assert.equal(first.values[migration], true);
  assert.equal(first.writes.length, 1);
  await first.send({ kind: 'settings:get' }); assert.equal(first.writes.length, 1);
  await first.send({ kind: 'auto:set', enabled: false }, first.options); await settle();
  assert.deepEqual(first.values.settings, { auto: false, expanded: true, collectionMinutes: 10, collectionWaitMinutes: 1 }); assert.equal(first.registered.length, 0);
  assert.ok(first.calls.includes('dispose:1')); assert.equal(first.calls.includes('dispose:2'), false);
  assert.equal(first.calls.includes('remove-permission'), false);
  const restarted = await setup(first.values);
  assert.deepEqual(await restarted.send({ kind: 'settings:get' }), { auto: false, expanded: true, collectionMinutes: 10, collectionWaitMinutes: 1 }); assert.equal(restarted.registered.length, 0);
  assert.equal(restarted.writes.length, 0);
});

test('collection minutes persist independently of automatic and expanded preferences, including legacy v032 marker', async () => {
  const app = await setup({ settings: { auto: false, expanded: true }, 'toc-v032-auto-migrated': true });
  assert.deepEqual(await app.send({ kind: 'collection:set', minutes: 3, waitMinutes: 2 }, app.options), { auto: false, expanded: true, collectionMinutes: 3, collectionWaitMinutes: 2 });
  await app.send({ kind: 'settings:set', expanded: false });
  await app.send({ kind: 'auto:set', enabled: true }, app.options);
  assert.deepEqual(app.values.settings, { auto: true, expanded: false, collectionMinutes: 3, collectionWaitMinutes: 2 });
  const restarted = await setup(app.values);
  assert.deepEqual(await restarted.send({ kind: 'settings:get' }), { auto: true, expanded: false, collectionMinutes: 3, collectionWaitMinutes: 2 });
  assert.equal(restarted.writes.length, 0);
  for (const minutes of [1, 10]) assert.equal((await restarted.send({ kind: 'collection:set', minutes }, restarted.options)).collectionMinutes, minutes);
});

test('collection settings reject invalid ranges, types, extra keys and any unverified options sender', async () => {
  const app = await setup(); const before = structuredClone(app.values.settings), writeCount = app.writes.length;
  for (const minutes of [0, 21, -1, 1.5, NaN, Infinity, '3', null, undefined, true]) {
    assert.equal(app.send({ kind: 'collection:set', minutes }, app.options), undefined);
  }
  assert.equal(app.send({ kind: 'collection:set', minutes: 3, expanded: false }, app.options), undefined);
  assert.equal(app.send({ kind: 'collection:set', minutes: 3 }), undefined);
  for (const sender of [
    { ...app.options, id: 'other-extension' },
    { ...app.options, url: `${app.options.url}?fake` },
    { ...app.options, url: 'https://evil.test/options.html' },
    { ...app.options, tab: { id: 4, incognito: true } },
  ]) assert.equal(app.send({ kind: 'collection:set', minutes: 3 }, sender), undefined);
  await settle(); assert.deepEqual(app.values.settings, before); assert.equal(app.writes.length, writeCount);
});

test('queued collection and panel changes preserve both preferences', async () => {
  const app = await setup();
  await Promise.all([app.send({ kind: 'collection:set', minutes: 2 }, app.options), app.send({ kind: 'settings:set', expanded: true })]);
  assert.deepEqual(app.values.settings, { auto: true, expanded: true, collectionMinutes: 2, collectionWaitMinutes: 1 });
});

test('withheld mandatory permission does not register; permission changes respect persistent auto preference', async () => {
  const app = await setup({}, false); assert.equal(app.registered.length, 0);
  assert.equal((await app.send({ kind: 'auto:set', enabled: true }, app.options)).error, 'permission-required');
  app.grant(true); app.mock.permissions.onAdded.emit({ origins: ['https://chatgpt.com/*'] }); await settle();
  assert.equal(app.registered.length, 1);
  app.grant(false); app.mock.permissions.onRemoved.emit({ origins: ['https://chatgpt.com/*'] }); await settle();
  assert.equal(app.registered.length, 0); assert.equal(app.values.settings.auto, true);
  app.grant(true); await app.send({ kind: 'auto:set', enabled: false }, app.options);
  app.mock.permissions.onAdded.emit({ origins: ['https://chatgpt.com/*'] }); await settle(); assert.equal(app.registered.length, 0);
});

test('cache broker allows trusted same-origin SPA tail writes while reads stay on current route', async () => {
  const app = await setup(); const current = app.page.url, other = 'https://chatgpt.com/c/b';
  assert.equal(await app.send({ kind: 'cache:get', context: current }), undefined);
  assert.equal(await app.send({ kind: 'cache:set', state: state(current) }), true);
  const moved = { ...app.page, url: other };
  app.setTab({ id: 1, url: other, incognito: false });
  assert.equal(await app.send({ kind: 'cache:set', state: state(current) }, moved), true);
  assert.equal(await app.send({ kind: 'cache:set', state: state('https://chatgpt.com/c/unseen') }, moved), true);
  assert.equal(app.send({ kind: 'cache:set', state: state('http://127.0.0.1/c/unseen') }, moved), undefined);
  assert.equal(await app.send({ kind: 'cache:get', context: current }, moved), undefined);
  for (const sender of [{ ...app.page, id: 'other-extension' }, { ...app.page, frameId: 1 }, { ...app.page, tab: { id: 1, incognito: true } }, { ...app.page, url: 'https://evil.test/c/a' }]) {
    assert.equal(app.send({ kind: 'cache:get', context: current }, sender), undefined);
    assert.equal(app.send({ kind: 'cache:set', state: state(current) }, sender), undefined);
  }
  assert.equal(app.send({ kind: 'cache:clear' }), undefined);
  assert.equal(await app.send({ kind: 'cache:clear' }, app.options), true); assert.equal(app.values[CACHE_KEY], undefined);
});

test('freshly awakened background accepts old-route flush without an earlier route read or in-memory authorization', async () => {
  const sleeping = await setup(); const previous = sleeping.page.url;
  await sleeping.send({ kind: 'cache:set', state: state(previous) });
  const awakened = await setup(sleeping.values); const moved = { ...awakened.page, url: 'https://chatgpt.com/c/new-route' };
  awakened.setTab({ id: 1, url: moved.url, incognito: false });
  const tail = state(previous); tail.entries[0].text = 'latest pre-navigation body';
  assert.equal(await awakened.send({ kind: 'cache:set', state: tail }, moved), true);
  assert.equal(awakened.values[CACHE_KEY].records[0].state.entries[0].text, 'latest pre-navigation body');
  assert.equal(await awakened.send({ kind: 'cache:get', context: previous }, moved), undefined);
});

test('SPA cache reads use the live tab route even when Firefox retains the sender document URL', async () => {
  const app = await setup(); const first = app.page.url, second = 'https://chatgpt.com/c/b';
  const savedFirst = state(first), savedSecond = state(second);
  await app.send({ kind: 'cache:set', state: savedFirst });
  await app.send({ kind: 'cache:set', state: savedSecond });
  app.setTab({ id: 1, url: second, incognito: false });
  assert.deepEqual(await app.send({ kind: 'cache:get', context: second }), savedSecond);
  assert.equal(await app.send({ kind: 'cache:get', context: first }), undefined);
  app.setTab({ id: 1, url: first, incognito: false });
  assert.deepEqual(await app.send({ kind: 'cache:get', context: first }), savedFirst);
  for (const tab of [
    { id: 1, url: 'https://chatgpt.com/c/c', incognito: false },
    { id: 1, url: 'https://evil.test/c/b', incognito: false },
    { id: 1, url: second, incognito: true },
    { id: 1, incognito: false },
    null,
  ]) {
    app.setTab(tab);
    assert.equal(await app.send({ kind: 'cache:get', context: second }), undefined);
  }
});

test('malformed cache messages and incognito options cannot write settings or clear cache', async () => {
  const app = await setup(); const saved = state(app.page.url);
  assert.equal(app.send({ kind: 'cache:set', state: { ...saved, dom: {} } }), undefined);
  assert.equal(app.send({ kind: 'cache:get', context: app.page.url, extra: true }), undefined);
  assert.equal(app.send({ kind: 'auto:set', enabled: false }), undefined);
  const privateOptions = { ...app.options, tab: { id: 4, incognito: true } };
  assert.equal(app.send({ kind: 'auto:set', enabled: false }, privateOptions), undefined);
  assert.equal(app.send({ kind: 'cache:clear' }, privateOptions), undefined);
  assert.equal(app.values.settings.auto, true);
});

test('separate collection moves only the caller and respects manual moves and other tabs', async () => {
  const {mock,send,page,options,setTab}=await setup();
  const tab={...page.tab,url:page.url,windowId:10,index:1};
  const home={id:10,type:'normal',width:800,height:800,focused:true,tabs:[{id:2},tab]};
  const second={id:11,type:'normal',tabs:[tab]};
  const calls=[];
  mock.windows={
    get:async id=>id===10?home:second,
    create:async args=>{calls.push(args);return second;},
    update:async id=>{calls.push(id);},
  };
  mock.tabs.move=async (id,args)=>calls.push([id,args]);
  const start={kind:'collection:separate',context:page.url,offset:200};
  const back={kind:'collection:return',origin:10,separate:11,index:1};
  assert.equal(send(start,options),undefined);
  assert.equal(send({...back,tabId:2}),undefined);
  assert.equal(send({...back,index:-1}),undefined);
  setTab({...tab,pinned:true});
  assert.equal(await send(start),null);
  setTab(tab);
  assert.equal(await send({...start,context:page.url+'b'}),null);
  home.tabs=[tab];
  assert.equal(await send(start),null);
  home.tabs.unshift({id:2});
  assert.equal(calls.length,0);
  assert.deepEqual(await send(start),{origin:10,separate:11,index:1});
  assert.equal(calls[0].tabId,1);
  assert.equal(calls[0].width,800);
  assert.equal(calls[1],10);
  assert.equal(await send(back),false);
  setTab({...tab,windowId:11});
  second.tabs.push({id:3});
  assert.equal(await send(back),false);
  second.tabs.pop();
  home.incognito=true;
  assert.equal(await send(back),false);
  home.incognito=false;
  assert.equal(await send(back),true);
  assert.deepEqual(calls.slice(2),[[1,{windowId:10,index:1}]]);
  assert.equal(send({...start,offset:201}),undefined);
  assert.equal(send({...back,layout:[1]}),undefined);
});

test('leave a strip for collection and restore only untouched work windows', async () => {
  for (const state of ['normal','maximized']) for (const resized of [false,true]) {
    const {mock,send,page,setTab}=await setup();
    const tab={...page.tab,url:page.url,windowId:10,index:1};
    setTab(tab);
    let home={id:10,type:'normal',state,left:0,top:0,width:1920,height:1080,focused:true,tabs:[{id:2},tab]};
    mock.windows={
      get:async id=>id===10?home:{id:11,tabs:[tab]},
      create:async args=>{
        assert.equal(args.width,1920);
        setTab({...tab,windowId:11});
        return {id:11};
      },
      update:async (id,change)=>{
        assert.equal(id,10);
        return home={...home,...change};
      },
    };
    mock.tabs.move=async()=>{};
    const address=await send({kind:'collection:separate',context:page.url,offset:0});
    assert.equal(home.width,1720);
    assert.equal(home.state,'normal');
    if (resized) home.width=1400;
    assert.equal(await send({kind:'collection:return',...address}),true);
    assert.equal(home.state,resized?'normal':state);
    if (resized || state==='normal') assert.equal(home.width,resized?1400:1920);
  }
});

test('turn request checks live conversation, top frame and fixed arguments', async () => {
  const {mock,send,page,setTab}=await setup();
  const message={kind:'navigation:turn',context:page.url,messageId:'m-1',ticket:crypto.randomUUID()};
  let calls=0;
  mock.scripting.executeScript=async opts=>{
    calls++;
    assert.equal(opts.world,'MAIN');
    assert.deepEqual(opts.target,{tabId:1,frameIds:[0]});
    assert.deepEqual(opts.args,[message.context,message.messageId,message.ticket]);
    return [{result:'key'}];
  };
  assert.equal(send({...message,tabId:2}),undefined);
  assert.equal(send({...message,messageId:'x y'}),undefined);
  assert.equal(send(message,{...page,frameId:2}),undefined);
  setTab({...page.tab,url:page.url+'b'});
  assert.equal(await send(message),'tab-mismatch');
  setTab({...page.tab,url:page.url});
  assert.equal(await send(message,{...page,url:page.url+'b'}),'key');
  assert.equal(calls,1);
});
