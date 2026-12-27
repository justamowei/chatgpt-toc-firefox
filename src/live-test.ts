import { BATCH_PAGES, BUILD_REVISION } from './config';
import type { IndexStore, Navigator } from './core';
import type { DomAdapter } from './dom';
import { conversationContext } from './persistence';

interface Session {
  footer: HTMLElement;
  status: HTMLElement;
  signal: AbortSignal;
  store: IndexStore;
  adapter: DomAdapter;
  navigator: Navigator;
  busy(): boolean;
  cancel(): void;
  readHistory(): Promise<void>;
  history(): { state: string; pages: number; count: number };
  navigate(id: string, trusted: boolean): Promise<void>;
}

function titleMatches(title: string): boolean {
  const clean = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ');
  const current = clean(document.title);
  return current === clean(title) || current.replace(/^ChatGPT\s*[-–—|]\s*/i, '')
    .replace(/\s*[-–—|]\s*ChatGPT$/i, '') === clean(title);
}

function download(json: string): void {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  link.href = url;
  link.download = 'chatgpt-toc-live-' + Date.now() + '.json';
  try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
}

// Resource Timing gives the original request name, not necessarily the
// post-redirect page size. Only emit counts, never any URL or cursor.
function pageRequests(started: number): object {
  const path = location.origin + '/backend-api/conversations/' + location.pathname.split('/').filter(Boolean).at(-1);
  let total = 0, older = 0, withSize = 0, ms = 0;
  for (const entry of performance.getEntriesByType('resource')) {
    if (entry.startTime < started || !entry.name.startsWith(path + '?')) continue;
    const query = new URL(entry.name).searchParams;
    total++; ms += entry.duration;
    if (query.has('before')) {
      older++;
      if (query.has('num_turns')) withSize++;
    }
  }
  return { total, older, withSize, ms: Math.round(ms) };
}

// Included only in the local, title-scoped build. No control endpoint, message
// listener, tab enumeration, or access to the history response in this runner.
export function installLiveTest(title: string, session: Session): void {
  const { footer, status, signal, store, adapter, navigator } = session;
  const start = document.createElement('button'), save = document.createElement('button');
  start.id = 'toc-live-test'; start.type = save.type = 'button';
  const label = BATCH_PAGES ? '批次實測並下載' : '實測跳轉並下載';
  start.textContent = label;
  start.title = '背景讀取後跳到中間、最後、第一、最後一筆提問。將效能報告下載到本機。按 Esc 停止。';
  if (BATCH_PAGES) start.title += '向上補頁時會在此分頁暫時提高目前對話的分頁筆數。';
  save.textContent = '重存報告'; save.hidden = true;
  footer.prepend(start, save);
  let latest = '', reportContext = '';
  save.addEventListener('click', event => {
    if (event.isTrusted && latest && reportContext === conversationContext(location.href) && titleMatches(title)) download(latest);
  }, { signal });

  start.addEventListener('click', async event => {
    if (!event.isTrusted || start.disabled || document.hidden) return;
    const context = conversationContext(location.href), epoch = store.epoch;
    if (!context || context !== store.context || !titleMatches(title)) {
      status.textContent = '請在指定的對話開啟實測，並等分頁標題載入。'; return;
    }
    if (session.busy()) { status.textContent = '請等目前的讀取或導航結束再實測。'; return; }
    const before = adapter.diagnostic().scroll;
    if (!store.mounted.size || before.client <= 0 || before.height - before.client - before.top > 100) {
      status.textContent = '請等對話載入並捲到最下方，再按實測。'; return;
    }
    const run = new AbortController();
    const current = () => !signal.aborted && !run.signal.aborted && !document.hidden && store.epoch === epoch &&
      context === store.context && context === conversationContext(location.href) && titleMatches(title);
    const stop = () => { run.abort(); session.cancel(); };
    const options = { capture: true, passive: true, signal: run.signal };
    document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); }, options);
    for (const type of ['pointerdown', 'wheel', 'touchstart', 'keydown', 'input']) {
      document.addEventListener(type, e => {
        if (e.isTrusted && !e.composedPath().includes(start)) stop();
        else if (e.isTrusted && e instanceof KeyboardEvent && e.key === 'Escape') stop();
      }, options);
    }
    start.disabled = true; save.hidden = true;
    start.textContent = '實測中 · 背景讀取';
    const began = performance.now();
    const jumps: object[] = [];
    const report = {
      version: browser.runtime.getManifest().version, revision: BUILD_REVISION,
      initial: { mounted: store.mounted.size, top: before.top, height: before.height, client: before.client, width: before.width },
      history: { state: 'idle', count: 0, pages: 0, ms: 0 }, jumps, outcome: 'incomplete',
    };
    try {
      await session.readHistory();
      if (!current() || session.history().state === 'cancelled') return;
      report.history = { ...session.history(), ms: Math.round(performance.now() - began) };
      const ids = store.entries.filter(e => e.stable).map(e => e.id);
      const count = ids.length;
      if (report.history.state !== 'loaded' || report.history.count !== count) {
        report.outcome = 'history-failed'; return;
      }
      if (count <= 100) { report.outcome = 'too-short'; return; }
      const ranks = new Map(ids.map((id, i) => [id, i + 1]));
      const targets = [Math.ceil(count / 2), count, 1, count];
      for (const target of targets) {
        if (!current()) return;
        const id = ids[target - 1], started = performance.now();
        start.textContent = '實測 ' + (jumps.length + 1) + '/4 · 第 ' + target + ' 筆';
        const trace: object[] = [];
        const prior = adapter.lastLoadReport;
        adapter.onStep = () => {
          const { timings, scroll, lastAttempt, renderer } = adapter.diagnostic();
          const timing = timings.at(-1)!;
          const visible = adapter.nearestVisiblePrompt();
          // An answer may fill the viewport without its prompt. Retain a
          // separate estimate from the ordered history in that case.
          const distance = visible ? null : adapter.distanceTo(ids[0]);
          trace.push({ ...timing, atMs: Math.round(performance.now() - started), layout: renderer.state, batch: renderer.batch,
            visible: visible ? ranks.get(visible) ?? null : null, inferred: distance === null ? null : distance + 1,
            mounted: store.mounted.size, top: scroll.top, height: scroll.height,
            requested: timing.method === 'align' ? undefined : lastAttempt?.requested });
        };
        await session.navigate(id, event.isTrusted);
        delete adapter.onStep;
        if (!current()) return;
        const { renderer, load, geometry, prompts } = adapter.diagnostic();
        const ran = prior !== load;
        const result = ran ? navigator.state : 'unsupported';
        if (result === 'cancelled') return;
        const verified = result === 'located' && adapter.canLocate(id) && adapter.nodes.get(id)?.getAttribute('data-toc-located') === id;
        jumps.push({ target, result, verified, ms: Math.round(performance.now() - started),
          reason: ran ? navigator.lastStopReason : 'unselectable', steps: ran ? load.steps : 0,
          renderer: ran ? renderer : null, requests: pageRequests(started), geometry, prompts, trace });
        if (!verified) { report.outcome = 'miss'; return; }
      }
      report.outcome = 'complete';
    } catch {
      report.outcome = 'error';
    } finally {
      delete adapter.onStep;
      const publish = current() && report.outcome !== 'incomplete';
      run.abort();
      start.disabled = false; start.textContent = label;
      if (publish) {
        latest = JSON.stringify(report, null, 2); reportContext = context; save.hidden = false;
        const summary: Record<string, string> = { complete: '4 次跳轉都已核對', miss: '第 ' + jumps.length + ' 次未命中',
          'too-short': '只有 ' + report.history.count + ' 筆提問，未跳轉', 'history-failed': '背景讀取未完成', error: '實測中斷' };
        status.textContent = summary[report.outcome] + '。請查看下載或按「重存報告」。';
        download(latest);
      }
    }
  }, { signal });
}
