import { PageObservation } from './observation';
import { DEFAULT_SETTINGS, IndexStore, Navigator, normalize, validSettings, type NavState, type Position } from './core';
import { DomAdapter, type Direction } from './dom';
import { supported, BUILD_REVISION } from './config';
import { styles } from './styles';
import { cancelsNavigation } from './interaction';
import { conversationContext, PersistentIndex, runtimeIndexBackend } from './persistence';
import { NATIVE_MOUNT_WAIT, nativeArrival, nativeMessageId, textVersion, validNativeJump, type NativeJump } from './native-navigation';
type Instance = { show(): void; dispose(): void };
const world = globalThis as typeof globalThis & { __chatgptToc?: Instance };
const RAIL_LIMIT = 20;
if (window === window.top && !browser.extension.inIncognitoContext && supported(location.href)) {
  if (world.__chatgptToc) world.__chatgptToc.show();
  else world.__chatgptToc = start();
}
function start(): Instance {
  let alive = true, expanded = false, query = '', railKey = '', navigationToken = 0, uiRevision = 0;
  let targetWitness: { id: string; text: string } | null = null;
  let locatedPrompt: string | null = null, clearing = false;
  let currentPrompt: string | undefined, listGeneration = 0, listQuery = '';
  let renderedEntries: typeof store.entries = [], renderedQuarantine: typeof store.quarantine = [];
  let railEntries: typeof store.entries = [], renderedRail: typeof store.entries = [], railStart = 0;
  const listButtons = new Map<string, HTMLButtonElement>(), railButtons = new Map<string, HTMLButtonElement>();
  let currentLocatable = new Set<string>();
  let listBuilt = false, listFrame: number | undefined, currentFrame: number | undefined;
  let returnPosition: Position | null = null, returnEpoch = -1, refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let navigationPending = false, operation: AbortController | null = null;
  let waitingForNative = false, nativeResult: string | null = null, nativeMiss: { context: string; id: string } | null = null;
  let collecting = false, collectionStart = 0, collectionSettings = DEFAULT_SETTINGS;
  const events = new AbortController();
  const store = new IndexStore();
  let restoredContext = '', restoreToken = 0, navigationRequest = 0;
  let pendingRestore: Promise<void> | null = null;
  const persistence = new PersistentIndex(runtimeIndexBackend(), store, {
    incognito: browser.extension.inIncognitoContext, onStatus: () => { if (alive) render(); },
  });
  // A disabled Firefox content context cannot run teardown JavaScript. Remove
  // its inert DOM when a new context starts, before creating the single root.
  for (const stale of document.querySelectorAll('#chatgpt-toc-root')) stale.remove();
  for (const stale of document.querySelectorAll('[data-chatgpt-toc-highlight]')) {
    stale.removeAttribute('data-chatgpt-toc-highlight'); stale.removeAttribute('data-toc-located');
  }
  const host = document.createElement('div'); host.id = 'chatgpt-toc-root';
  const shadow = host.attachShadow({ mode: 'open' });
  function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag); node.className = className; node.textContent = text; return node;
  }
  function button(text: string, action: () => void, className = '', persistent = true): HTMLButtonElement {
    const node = make('button', className, text); node.type = 'button'; node.addEventListener('click', action, persistent ? { signal: events.signal } : undefined); return node;
  }
  const css = make('style'); css.textContent = styles; shadow.append(css);
  const shell = make('div', 'shell'), panel = make('section', 'panel'), rail = make('nav', 'rail');
  panel.id = 'toc-panel'; panel.setAttribute('aria-label', '對話目錄'); rail.setAttribute('aria-label', '提問快速導航');
  const toggle = button('目錄', () => setExpanded(!expanded), 'toggle'); toggle.setAttribute('aria-controls', panel.id);
  const railProgress = make('span', 'nav-progress'); railProgress.setAttribute('role', 'status');
  const markers = make('div', 'markers'), markTrack = make('div', 'mark-track'), markList = make('div', 'mark-list');
  const markMotion = make('span', 'mark-motion'); markMotion.setAttribute('aria-hidden', 'true');
  const markCursor = make('span', 'mark-cursor'); markCursor.hidden = true; markCursor.setAttribute('aria-hidden', 'true');
  markTrack.append(markList, markCursor, markMotion); markers.append(markTrack); rail.append(toggle, railProgress, markers);
  const header = make('header'), title = make('h2', '', '對話目錄'), close = button('×', () => setExpanded(false), 'close'); close.setAttribute('aria-label', '收合目錄');
  header.append(title, close);
  const searchWrap = make('div', 'search'), label = make('label', '', '搜尋已收錄提問'), input = make('input');
  input.id = 'toc-search'; input.type = 'search'; input.placeholder = '搜尋提問…'; label.htmlFor = input.id; searchWrap.append(label, input);
  const scope = make('div', 'scope'), list = make('ul', 'list'), status = make('p', 'status');
  scope.id = 'toc-scope'; list.id = 'toc-list'; status.id = 'toc-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const footer = make('footer');
  const earlier = button('收集整段對話', () => { void navigate(null); }); earlier.id = 'toc-earlier';
  const back = button('回到剛才位置', () => { void restore(); }); back.id = 'toc-back';
  const stop = button('停止', () => {
    const wasWaiting = collecting && adapter.headQuietMs > 0 && navigator.state === 'loading';
    cancel();
    if (wasWaiting) status.textContent = `已結束等待，保留本頁已收錄的 ${store.entries.length} 則提問。完整歷史尚未核對。`;
  }); stop.id = 'toc-stop';
  const settings = button('設定', () => { void browser.runtime.sendMessage({ kind: 'options:open' }).catch(() => { if (alive) status.textContent = '無法開啟設定，請從 Firefox 附加元件頁開啟。'; }); });
  const copyDirectory = button('複製目錄', () => { void copyThisDirectory(); }); copyDirectory.id = 'toc-copy';
  copyDirectory.title = '複製此對話目前收錄的提問全文';
  const clearPage = button('清除本頁目錄', () => { void clearThisPage(); }); clearPage.id = 'toc-clear-page';
  clearPage.title = '清除目前對話的本機目錄後，重新收錄畫面上已掛載的提問';
  const disable = button('停用此頁', dispose); disable.id = 'toc-disable';
  const diagnosis = make('pre', 'diagnosis'); diagnosis.id = 'toc-diagnosis'; diagnosis.hidden = true;
  const copyDiagnosis = button('複製診斷', () => {
    const text = diagnosis.textContent;
    if (text) void copyText(text, '已複製頁面診斷到剪貼簿。');
  }); copyDiagnosis.id = 'toc-copy-diagnosis'; copyDiagnosis.hidden = true;
  diagnosis.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;user-select:text;max-height:150px;overflow:auto;margin:0 14px 12px';
  const observation = new PageObservation();
  const observePage = button('開始觀察', () => {
    if (observation.active) {
      observation.stop(); observePage.textContent = '開始觀察';
      diagnose.click();
    } else {
      observation.start(); observePage.textContent = '停止觀察並產生診斷';
    }
  }); observePage.id = 'toc-observe';
  const diagnose = button('頁面診斷', () => {
    // Counts only; no conversation text, IDs, URLs, or account information.
    const counts: Record<string, number> = {};
    for (const [label, selector] of Object.entries({ main: 'main', legacyRole: '[data-message-author-role]', turnShell: '[data-testid^="conversation-turn-"][data-turn]', turnKey: '[data-turn-key]', userBubble: '[data-user-message-bubble]', conversationRole: '[data-conversation-role]', agentStart: '[data-chatgpt-agent-turn-start]' })) counts[label] = document.querySelectorAll(selector).length;
    diagnosis.textContent = JSON.stringify({ version: browser.runtime.getManifest().version, revision: BUILD_REVISION, collected: store.entries.length,
      observed: store.retainedCount, mounted: store.mounted.size, quarantined: store.quarantine.reduce((n, g) => n + g.entries.length, 0),
      limitReason: store.limitReason, quarantineReasons: [...new Set(store.quarantine.map(group => group.reason))],
      navigation: { ...adapter.diagnostic(), stopReason: navigator.lastStopReason, native: nativeResult }, observation: observation.export(), ...counts }, null, 2); diagnosis.hidden = false; copyDiagnosis.hidden = false;
  }); diagnose.id = 'toc-diagnose';
  footer.append(earlier, back, stop, copyDirectory, clearPage, settings, disable, diagnose, observePage);
  const hint = make('div', 'hint', 'Shift＋O 開啟 · Esc 收合');
  panel.append(header, searchWrap, scope, list, status, footer, diagnosis, copyDiagnosis, hint); shell.append(panel, rail); shadow.append(shell); document.documentElement.append(host);
  const adapter = new DomAdapter(store, refresh, (kind, id) => observation.note(kind, id), showMotion);
  const labels: Record<NavState, string> = { idle: '請選取已收錄的提問。', loading: '正在尋找訊息…', located: '已定位並高亮正確訊息。', cancelled: '已停止導航。', 'timed-out': '已達載入上限；可稍後重試。', unsupported: '目前頁面無法完成導航，請更新導航器。', 'not-found': '尚未找到這則訊息，可繼續載入。' };
  function showProgress(message: string, indicator: string): void {
    if (status.textContent !== message) status.textContent = message;
    if (railProgress.textContent !== indicator) railProgress.textContent = indicator;
  }
  function showNavigation(state: NavState, message = labels[state], indicator = ''): void {
    host.dataset.navigation = state; showProgress(message, indicator);
    markers.removeAttribute('data-waiting');
    if (state === 'loading' && collecting) markers.dataset.direction = 'older';
    else delete markers.dataset.direction;
    stop.hidden = state !== 'loading'; earlier.disabled = state === 'loading';
    stop.textContent = '停止';
  }
  const directionLabel = { older: { arrow: '↑', word: '往上' }, newer: { arrow: '↓', word: '往下' } };
  function showMotion(phase: 'jump' | 'search', direction: Direction | null): void {
    if (!alive || navigator.state !== 'loading' || collecting) return;
    if (direction) markers.dataset.direction = direction;
    else delete markers.dataset.direction;
    const motion = direction && directionLabel[direction];
    if (phase === 'search' && motion) {
      showProgress(`${motion.arrow} 正在${motion.word}搜尋${direction === 'older' ? '較早' : '較新'}的訊息…`, `${motion.arrow} 搜尋`);
    } else if (motion) {
      showProgress(`${motion.arrow} 正在${motion.word}跳轉並核對位置…`, `${motion.arrow} 跳轉`);
    } else {
      showProgress('正在核對目標位置…', '核對位置');
    }
  }
  const navigator = new Navigator(adapter, state => {
    if (!alive) return;
    if (state === 'loading' && collecting) showNavigation(state, '↑ 正在往上收集…', '↑ 收集');
    else showNavigation(state);
    if (navigator.lastStopReason === 'unstable') status.textContent = '已找到這則訊息，但頁面捲動位置未穩定。';
    if (state === 'idle' && navigator.lastStopReason === 'wait-limit') status.textContent =
      `已等待 ${collectionSettings.collectionWaitMinutes} 分鐘，暫無較早提問。本次新增 ${Math.max(0, store.entries.length - collectionStart)} 則，完整歷史尚未核對。`;
    if (state === 'timed-out') status.textContent = navigator.lastStopReason === 'batch-limit'
      ? `已達本次${collecting ? '收集' : '尋找'}步數上限，${collecting ? `新增 ${Math.max(0, store.entries.length - collectionStart)} 則；可繼續收集。` : '目標尚未重新掛載，可重試。'}`
      : `已達本次${collecting ? '收集' : '尋找'}時間上限，${collecting ? `新增 ${Math.max(0, store.entries.length - collectionStart)} 則；可繼續收集。` : '目標尚未重新掛載，可重試。'}`;
  });
  let port: browser.runtime.Port | null = browser.runtime.connect({ name: 'toc-lifecycle' });
  port.onMessage.addListener(message => { if (isDispose(message)) dispose(); });
  // Firefox closes ports when its event page idles; that is not permission revocation.
  // The content instance remains local. Explicit dispose messages also reach pages
  // without a live port through background.ts's tabs.sendMessage fallback.
  port.onDisconnect.addListener(() => { port = null; });
  function isDispose(message: unknown): boolean { return !!message && typeof message === 'object' && Object.keys(message).length === 1 && (message as { kind?: string }).kind === 'dispose'; }
  const runtimeListener = (message: unknown, sender: browser.runtime.MessageSender) => {
    if (sender.id === browser.runtime.id && isDispose(message)) dispose();
  };
  browser.runtime.onMessage.addListener(runtimeListener);
  function cancel(): void {
    targetWitness = null; navigationToken++; navigationPending = false; operation?.abort(); operation = null;
    if (waitingForNative) {
      waitingForNative = false; nativeResult = 'cancelled';
      if (alive) showNavigation('cancelled');
    }
    navigator.cancel();
  }
  function setExpanded(value: boolean, focus = true, persist = true): void {
    if (!alive) return;
    expanded = value; panel.hidden = !expanded; toggle.setAttribute('aria-expanded', String(expanded));
    if (expanded) render();
    if (focus) uiRevision++;
    if (focus) (expanded ? input : toggle).focus({ preventScroll: true });
    if (persist) void browser.runtime.sendMessage({ kind: 'settings:set', expanded }).catch(() => {});
  }
  function updateCurrent(): void {
    if (!alive) return;
    const prompt = locatedPrompt && store.mounted.has(locatedPrompt) && adapter.mounted(locatedPrompt)
      ? locatedPrompt : adapter.nearestVisiblePrompt();
    if (currentPrompt !== prompt) {
      for (const buttons of [listButtons, railButtons]) {
        if (currentPrompt) buttons.get(currentPrompt)?.setAttribute('aria-current', 'false');
        if (prompt) buttons.get(prompt)?.setAttribute('aria-current', 'true');
      }
      currentPrompt = prompt;
    }
    renderRail(prompt);
  }
  function renderRail(prompt: string | undefined): void {
    const index = railEntries.findIndex(entry => entry.id === prompt);
    const maxStart = Math.max(0, railEntries.length - RAIL_LIMIT);
    if (index !== -1 && (index < railStart || index >= railStart + RAIL_LIMIT))
      railStart = Math.max(0, index - Math.floor(RAIL_LIMIT / 2));
    railStart = Math.min(railStart, maxStart);
    const visible = railEntries.slice(railStart, railStart + RAIL_LIMIT);
    if (visible.length !== renderedRail.length || visible.some((entry, i) => entry !== renderedRail[i])) {
      const focused = shadow.activeElement instanceof HTMLButtonElement &&
        markList.contains(shadow.activeElement) ? shadow.activeElement.dataset.entryId : undefined;
      renderedRail = visible; railButtons.clear();
      const buttons = visible.map(entry => {
        const mark = button('', () => { void navigate(entry.id); }, 'mark', false);
        mark.dataset.entryId = entry.id; mark.title = entry.text.slice(0, 180);
        mark.setAttribute('aria-label', `定位：${mark.title}`);
        mark.setAttribute('aria-current', String(entry.id === prompt)); railButtons.set(entry.id, mark);
        return mark;
      });
      markList.replaceChildren(...buttons);
      if (focused) (railButtons.get(focused) ?? toggle).focus({ preventScroll: true });
    }
    const active = index >= railStart && index < railStart + visible.length;
    if (active) {
      const transform = `translateY(calc(${index - railStart} * var(--mark-size)))`;
      if (markCursor.style.transform !== transform) markCursor.style.transform = transform;
    }
    if (markCursor.hidden === active) markCursor.hidden = !active;
  }
  function render(): void {
    if (!alive) return;
    scope.textContent = `本頁已看過 ${store.entries.length} 則 · 目前掛載 ${store.mounted.size} 則。歷史尚未完整；${store.branchConfidence === 'unverified' ? '當前分支未完整核對；' : ''}搜尋涵蓋已觀察資料。` +
      (store.recoveredIds.size ? '已沿用保存的目錄排序。' : '') +
      (store.quarantine.length ? `另有 ${store.retainedCount - store.entries.length} 筆曾看過資料已隔離，僅供搜尋。` : '') +
      (store.limitReason ? `已達${store.limitReason === 'entries' ? '5000 筆記錄' : '500 萬字元'}保留上限，已停止新增；現有資料仍可搜尋。` : '') +
      ({ loading: ' 正在讀取本機目錄。', pending: ' 本機目錄儲存中。', saved: ' 已儲存於本機。', error: ' 本機儲存失敗，本頁資料仍保留。', off: '' }[persistence.status]);
    copyDirectory.disabled = clearing || !store.entries.length;
    clearPage.disabled = clearing || conversationContext(store.context) !== store.context;
    back.disabled = !returnPosition || returnEpoch !== store.epoch;
    currentLocatable = adapter.locatableIds();
    const selectable = (id: string, stable: boolean) =>
      store.mounted.has(id) ? currentLocatable.has(id) : stable && store.canSeek(id);
    // Collapse is a visibility update. Retain list nodes and its scroll position;
    // refresh cached rows only when data/search/order actually changes.
    const changed = !listBuilt || listQuery !== query ||
      renderedEntries.length !== store.entries.length || store.entries.some((e, i) => e !== renderedEntries[i]) ||
      renderedQuarantine.length !== store.quarantine.length || store.quarantine.some((g, i) => g !== renderedQuarantine[i]);
    if (expanded && changed) {
      listBuilt = true; listQuery = query;
      renderedEntries = [...store.entries]; renderedQuarantine = [...store.quarantine];
      const entries = store.search(query);
      const generation = ++listGeneration;
      if (listFrame !== undefined) cancelAnimationFrame(listFrame);
      const focused = shadow.activeElement instanceof HTMLElement ? shadow.activeElement.dataset.entryId : undefined;
      list.replaceChildren(); listButtons.clear();
      const rows: (() => HTMLLIElement)[] = [];
      for (const entry of entries) {
        rows.push(() => {
          const row = make('li');
          const choice = button(entry.text.slice(0, 180), () => { void navigate(entry.id); }, 'entry', false);
          choice.dataset.entryId = entry.id; choice.title = entry.text; choice.disabled = !selectable(entry.id, entry.stable);
          choice.setAttribute('aria-current', String(entry.id === currentPrompt));
          listButtons.set(entry.id, choice); row.append(choice); return row;
        });
      }
      const mountedOnlyText = new Set(entries.filter(entry => !entry.stable).map(entry => entry.text));
      const archived = store.quarantine.flatMap(group => group.entries.filter(entry => group.reason !== 'invalidated' ||
        !mountedOnlyText.has(entry.text))).filter(entry => !query || normalize(entry.text).includes(normalize(query)));
      if (archived.length) rows.push(() => make('li', 'empty', '身分未核對的舊紀錄 · 僅供搜尋'));
      for (const entry of archived) rows.push(() => { const row = make('li', 'archived'); row.textContent = entry.text.slice(0, 180); row.title = entry.text; return row; });
      if (!entries.length && !archived.length) rows.push(() => make('li', 'empty', query ? '沒有符合的已觀察提問。' : '尚未辨識到提問；可捲動對話讓網站掛載訊息。'));
      let cursor = 0;
      const appendBatch = () => {
        listFrame = undefined;
        if (!alive || generation !== listGeneration) return;
        const fragment = document.createDocumentFragment();
        const until = Math.min(rows.length, cursor + 60);
        while (cursor < until) fragment.append(rows[cursor++]());
        list.append(fragment);
        if (focused && expanded) listButtons.get(focused)?.focus({ preventScroll: true });
        if (cursor < rows.length) listFrame = requestAnimationFrame(appendBatch);
        list.setAttribute('aria-busy', String(cursor < rows.length));
      };
      appendBatch();
    } else if (expanded) {
      for (const entry of store.entries) { const row = listButtons.get(entry.id); if (row) {
        const disabled = !selectable(entry.id, entry.stable); if (row.disabled !== disabled) row.disabled = disabled;
      } }
    }
    const key = JSON.stringify([store.cacheRevision, [...currentLocatable]]);
    if (key !== railKey) {
      railKey = key;
      const first = renderedRail[0]?.id;
      // Keep the compact window filled from the same active directory used by
      // the expanded list, even when the conversation unmounts older turns.
      railEntries = store.entries.filter(entry => entry.stable && selectable(entry.id, entry.stable));
      railStart = Math.max(0, railEntries.findIndex(entry => entry.id === first));
    }
    updateCurrent();
  }
  function collect(direction?: 'older' | 'newer', records: MutationRecord[] = []): void {
    if (!alive) return;
    if (!supported(location.href)) { dispose(); return; }
    const snapshot = adapter.read();
    if (store.context && store.context !== snapshot.context) { query = ''; input.value = ''; }
    if (store.context && (store.context !== snapshot.context || store.branch !== snapshot.branch)) void persistence.flush().catch(() => {});
    let reset = false;
    // Capture short-lived, first-seen removed prompts as plain data before the
    // UI debounce. Never carry removed content across a route/known branch.
    if (!snapshot.submittedEdit && snapshot.context === store.context && snapshot.branch === store.branch) for (const entries of adapter.readRemoved(records)) {
      reset = store.merge({ ...snapshot, entries, observedHeadId: undefined, observedTailId: undefined }) || reset;
    }
    reset = store.merge(snapshot, direction ?? adapter.currentDirection() ?? 'observe') || reset;
    const target = targetWitness;
    if (target && (snapshot.disputedUserIds?.has(target.id) || store.mounted.has(target.id) &&
      store.entries.find(entry => entry.id === target.id)?.text !== target.text)) {
      cancel(); adapter.clearHighlight();
      status.textContent = '這則提問的內容已變更，請重新點選。';
    }
    adapter.remember();
    if (reset) { cancel(); locatedPrompt = null; adapter.clearHighlight(); adapter.clearReturnWitness(); returnPosition = null; returnEpoch = -1;
      status.textContent = snapshot.submittedEdit ? '已更新編輯後的對話目錄。' : store.quarantine.length ? '已重建當前對話目錄；未核對的舊版本仍可搜尋。' : '已切換對話，開始收集本頁提問。'; }
    if (restoredContext !== snapshot.context) {
      restoredContext = snapshot.context; const token = ++restoreToken, context = snapshot.context;
      pendingRestore = persistence.restore(context, () => adapter.read()).then(restored => {
        if (!alive || token !== restoreToken || store.context !== context) return;
        if (restored) { cancel(); adapter.remember(); render(); }
        persistence.schedule();
      }).catch(() => { if (alive && token === restoreToken) persistence.schedule(); })
        .finally(() => { if (token === restoreToken) pendingRestore = null; });
    } else persistence.schedule();
    if (collecting && store.limitReason && (navigationPending || navigator.state === 'loading')) {
      cancel(); status.textContent = '已達本機保留上限，收集已停止；已收錄資料仍可搜尋。';
    }
    host.setAttribute('data-theme', document.documentElement.classList.contains('dark') ? 'dark' : document.documentElement.classList.contains('light') ? 'light' : 'system');
    if (navigator.state === 'loading' && collecting) {
      const waiting = adapter.headQuietMs > 0;
      const stopLabel = waiting ? '結束等待' : '停止';
      if (stop.textContent !== stopLabel) stop.textContent = stopLabel;
      markers.toggleAttribute('data-waiting', waiting);
      if (waiting) {
        showProgress(`已收錄 ${store.entries.length} 則 · 等待較早提問（${Math.floor(adapter.headQuietMs / 1000)}／${collectionSettings.collectionWaitMinutes * 60} 秒）。`, '等待補載');
      } else {
        showProgress(`↑ 正在往上收集 · 本次新增 ${Math.max(0, store.entries.length - collectionStart)} 則 · 最多 ${collectionSettings.collectionMinutes} 分鐘，可按停止。`, '↑ 收集');
      }
    }
  }
  function refresh(direction?: 'older' | 'newer'): void {
    collect(direction);
    render();
  }
  function queue(records: MutationRecord[] = []): void {
    if (!alive) return;
    if (store.context !== location.origin + location.pathname) { clearTimeout(refreshTimer); refreshTimer = undefined; refresh(); return; }
    // Removed mounts must be captured immediately; ordinary streaming/scroll
    // events share one read so a token stream cannot rebuild the index per event.
    if (store.context === location.origin + location.pathname && adapter.readRemoved(records).length) collect(undefined, records);
    if (refreshTimer === undefined) refreshTimer = setTimeout(() => { refreshTimer = undefined; collect(); render(); }, 120);
  }
  function canReloadConversation(): boolean {
    if (document.querySelector('[data-testid="stop-button"]')) return false;
    const draft = document.querySelector<HTMLElement>(composer);
    const draftText = draft instanceof HTMLTextAreaElement ? draft.value : draft?.textContent;
    if (draftText?.trim()) return false;
    const form = draft?.closest('form');
    if (form?.querySelector('[data-testid="send-button"]:not(:disabled), [data-testid*="attachment"], [data-testid*="file-chip"]')) return false;
    return ![...document.querySelectorAll<HTMLElement>(editInput)].some(editor =>
      editor !== draft && editor.getClientRects().length > 0 && editor.closest(editScope));
  }
  async function openNativeJump(jump: NativeJump, signal: AbortSignal): Promise<boolean> {
    waitingForNative = true; nativeResult = 'opening';
    const anchor = adapter.nearestVisiblePrompt();
    const direction = anchor ? store.seekDirection(jump.id, [anchor]) : null;
    const motion = direction && directionLabel[direction];
    showNavigation('loading', motion ? `${motion.arrow} 正在用 ChatGPT 原生定位${motion.word}跳轉…` : '正在用 ChatGPT 原生定位跳到指定提問…',
      motion ? `${motion.arrow} 直跳` : '直接跳轉');
    if (direction) markers.dataset.direction = direction;
    let requested = false, opening = false;
    try {
      await persistence.flush();
      if (signal.aborted || !canReloadConversation()) return false;
      requested = true;
      const prepared = await browser.runtime.sendMessage({ kind: 'native:prepare', jump });
      if (prepared !== true || signal.aborted || conversationContext(location.href) !== jump.context ||
        !canReloadConversation() || adapter.mounted(jump.id)) return false;
      const address = new URL(jump.context);
      address.searchParams.set('messageId', jump.messageId);
      observation.note('plugin-native-jump', jump.id);
      location.assign(address.href);
      opening = true;
      return true;
    } catch { return false; }
    finally {
      if (requested && !opening) void browser.runtime.sendMessage({ kind: 'native:discard', context: jump.context, requestId: jump.requestId }).catch(() => {});
    }
  }
  async function resumeNativeJump(): Promise<void> {
    const context = conversationContext(location.href);
    if (!context) return;
    // ChatGPT can remove messageId with replaceState before document_idle.
    const initialURL = performance.getEntriesByType('navigation')[0]?.name;
    const messageId = nativeArrival(context, location.href, initialURL);
    if (!messageId) return;
    const request = navigationRequest, startUi = uiRevision;
    const jump: unknown = await browser.runtime.sendMessage({ kind: 'native:take', context, messageId }).catch(() => undefined);
    if (!validNativeJump(jump) || jump.context !== context || jump.messageId !== messageId) return;
    await pendingRestore;
    if (!alive || clearing || navigationRequest !== request || store.context !== context || conversationContext(location.href) !== context) return;
    cancel(); const token = ++navigationToken, epoch = store.epoch;
    operation = new AbortController(); navigationPending = true; waitingForNative = true; nativeResult = 'verifying';
    const signal = operation.signal;
    showNavigation('loading', '正在核對 ChatGPT 跳轉後的訊息…', '核對訊息');
    if (uiRevision === startUi) { uiRevision++; setExpanded(jump.expanded, false, false); }
    returnPosition = jump.position; returnEpoch = epoch; adapter.setReturnWitness(jump.position);
    render();
    const live = () => alive && !signal.aborted && token === navigationToken && epoch === store.epoch &&
      conversationContext(location.href) === context;
    const deadline = performance.now() + NATIVE_MOUNT_WAIT;
    let target: { id: string; text: string } | undefined, mismatch = false;
    while (live() && performance.now() < deadline) {
      refresh();
      if (!live()) return;
      const mounted = store.entries.filter(entry => nativeMessageId(entry.id) === messageId && adapter.mounted(entry.id));
      const entry = mounted.length === 1 ? mounted[0] : undefined;
      if (entry && adapter.canLocate(entry.id)) {
        if (await textVersion(entry.text) === jump.version && live()) { target = entry; break; }
        mismatch = true;
      } else if (mounted.length > 1) mismatch = true;
      await new Promise<void>(resolve => setTimeout(resolve, 100));
    }
    if (!live()) return;
    waitingForNative = false;
    if (!target) {
      nativeMiss = { context, id: messageId };
      const cached = store.entries.find(entry => entry.id === jump.id && store.canSeek(entry.id));
      if (!mismatch && cached && await textVersion(cached.text) === jump.version) target = cached;
      if (!live()) return;
      nativeResult = target ? 'fallback' : mismatch ? 'mismatch' : 'unverified';
    }
    if (!target) {
      navigationPending = false;
      showNavigation('not-found', mismatch ? '跳轉後的正文與原目錄不符，請重新點選提問。' : 'ChatGPT 尚未掛載指定提問，請重試。');
      return;
    }
    adapter.begin();
    targetWitness = target;
    const result = await navigator.run(target.id);
    if (!live()) return;
    navigationPending = false; targetWitness = null;
    if (result === 'located') {
      locatedPrompt = target.id;
      if (nativeResult === 'verifying') nativeResult = 'located';
    } else if (nativeResult === 'verifying') nativeResult = 'unverified';
    updateCurrent();
  }
  async function navigate(id: string | null): Promise<void> {
    if (!alive || clearing) return;
    observation.note(id === null ? 'collect-request' : 'navigate-request', id ?? undefined);
    refresh();
    const request = ++navigationRequest, context = store.context;
    if (pendingRestore) {
      // Restoring the stored index changes its epoch. Start navigation after
      // that initial restore instead of letting it cancel a just-started walk.
      await pendingRestore;
      if (!alive || request !== navigationRequest || context !== location.origin + location.pathname) return;
    }
    const entry = id === null ? undefined : store.entries.find(candidate => candidate.id === id);
    if (id !== null && (!entry ||
      (!adapter.canLocate(id) && (!entry.stable || !store.canSeek(id) || store.mounted.has(id))))) {
      status.textContent = '此目標的順序、正文或目前分支尚未核對；請先手動捲動至該則提問。'; return;
    }
    cancel(); locatedPrompt = null; const token = ++navigationToken, epoch = store.epoch;
    collecting = id === null; collectionStart = store.entries.length;
    operation = new AbortController(); navigationPending = true;
    if (collecting) {
      try {
        const value: unknown = await browser.runtime.sendMessage({ kind: 'settings:get' });
        if (!alive || token !== navigationToken || epoch !== store.epoch) return;
        collectionSettings = validSettings(value) ? value : DEFAULT_SETTINGS;
      } catch { collectionSettings = DEFAULT_SETTINGS; }
      if (!alive || token !== navigationToken || epoch !== store.epoch) return;
    }
    const position = await adapter.capture(operation.signal);
    if (!alive || token !== navigationToken || epoch !== store.epoch) return;
    returnPosition = position; returnEpoch = epoch; render();
    delete host.dataset.restored;
    adapter.begin(id === null ? collectionSettings.collectionWaitMinutes * 60_000 : undefined);
    targetWitness = entry ? { id: entry.id, text: entry.text } : null;
    nativeResult = null;
    const messageId = entry?.stable ? nativeMessageId(entry.id) : null;
    if (entry && messageId && conversationContext(context) === context && canReloadConversation() &&
      (nativeMiss?.context !== context || nativeMiss.id !== messageId) && adapter.prefersNativeJump(entry.id)) {
      const signal = operation.signal, version = await textVersion(entry.text);
      if (!alive || signal.aborted || token !== navigationToken || epoch !== store.epoch) return;
      if (await openNativeJump({ context, id: entry.id, messageId, requestId: crypto.randomUUID(), version, position, expanded }, signal)) return;
      if (!alive || signal.aborted || token !== navigationToken || epoch !== store.epoch) return;
      waitingForNative = false; nativeResult = 'fallback';
    }
    const result = await navigator.run(id, id === null ? collectionSettings.collectionMinutes * 60_000 : undefined, entry?.stable === false);
    if (!alive || token !== navigationToken) return;
    navigationPending = false;
    targetWitness = null;
    if (id !== null && result === 'located') locatedPrompt = id;
    updateCurrent();
  }
  async function copyThisDirectory(): Promise<void> {
    if (!alive || clearing || !store.entries.length) return;
    const text = store.entries.map((entry, index) => `${index + 1}. ${entry.text}`).join('\n\n');
    await copyText(text, `已複製 ${store.entries.length} 則提問到剪貼簿。`);
  }
  async function copyText(text: string, success: string): Promise<void> {
    const context = store.context;
    try {
      await window.navigator.clipboard.writeText(text);
      if (alive && context === store.context) status.textContent = success;
    } catch {
      if (alive && context === store.context) status.textContent = '無法寫入剪貼簿，請重試。';
    }
  }
  async function clearThisPage(): Promise<void> {
    const context = store.context, branch = store.branch;
    if (!alive || clearing || conversationContext(context) !== context) return;
    clearing = true; clearPage.disabled = true; navigationRequest++; restoreToken++; pendingRestore = null;
    cancel(); adapter.clearHighlight(); adapter.clearReturnWitness(); returnPosition = null; returnEpoch = -1;
    locatedPrompt = null;
    status.textContent = '正在清除這個對話的本機目錄…';
    try {
      await persistence.clearPage(context);
      if (!alive || store.context !== context || context !== location.origin + location.pathname) return;
      query = ''; input.value = '';
      store.reset(context, branch);
      adapter.resetPage();
      refresh();
      status.textContent = '已清除本頁目錄，並重新收錄目前畫面上的提問。';
    } catch {
      if (alive && store.context === context) status.textContent = '清除未完成，請重試。';
    } finally {
      clearing = false;
      if (alive) render();
    }
  }
  async function restore(): Promise<void> {
    const position = returnPosition, epoch = returnEpoch;
    if (!alive || clearing || !position || epoch !== store.epoch) { status.textContent = '原閱讀位置已失效，無法恢復。'; return; }
    if (!adapter.mounted(position.id) && !store.canSeek(position.anchorId ?? position.id)) {
      status.textContent = '原閱讀位置的順序尚未核對，請先手動捲動至原提問附近。'; return;
    }
    if (!adapter.mounted(position.id) && position.role === 'assistant' && !position.anchorId) {
      status.textContent = '原答案缺少可核對的提問錨點，請先手動捲動至原答案附近。'; return;
    }
    cancel(); locatedPrompt = null; const token = ++navigationToken;
    collecting = false;
    operation = new AbortController(); navigationPending = true;
    delete host.dataset.restored;
    adapter.begin();
    const result = await navigator.run(position.id);
    if (!alive || token !== navigationToken || epoch !== store.epoch) return;
    if (result !== 'located') { navigationPending = false; status.textContent = '原閱讀位置目前未掛載，尚未恢復。'; return; }
    const restored = await adapter.restore(position, operation.signal);
    if (!alive || token !== navigationToken || epoch !== store.epoch) return;
    navigationPending = false;
    status.textContent = restored ? '已回到剛才的閱讀位置。' : '原閱讀錨點已改變，位置未能精準恢復。';
    host.dataset.restored = String(restored); updateCurrent();
  }
  const observer = new MutationObserver(queue); observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'data-message-id', 'data-message-author-role', 'data-testid', 'data-fixture-branch', 'data-turn', 'data-turn-id', 'data-turn-key', 'data-user-message-bubble', 'data-conversation-role', 'data-chatgpt-agent-turn-start'] });
  const routeTimer = setInterval(() => { if (alive && store.context !== location.origin + location.pathname) refresh(); }, 500);
  window.addEventListener('popstate', refreshRoute, { signal: events.signal });
  function refreshRoute(): void { refresh(); }
  window.addEventListener('pagehide', event => {
    if (event.persisted) { cancel(); void persistence.flush().catch(() => {}); }
    else dispose();
  }, { signal: events.signal });
  window.addEventListener('pageshow', () => { if (alive) refresh(); }, { signal: events.signal });
  document.addEventListener('scroll', event => {
    if (event.composedPath().includes(host)) return;
    adapter.notePageScroll(event.target);
    if (currentFrame === undefined) currentFrame = requestAnimationFrame(() => { currentFrame = undefined; queue(); updateCurrent(); });
  }, { capture: true, passive: true, signal: events.signal });
  const composer = '#prompt-textarea';
  const editScope = '[data-testid^="conversation-turn-"], [data-turn-id][data-turn], [data-turn-key]';
  const editInput = 'textarea, [contenteditable="true"]';
  const editButton = '[data-testid="edit-message-button"], [data-testid="edit-button"]';
  let editSource: { id: string; context: string } | undefined;
  const recordEdit = (editor: HTMLElement): void => {
    if (editor.matches(composer)) return;
    adapter.noteEditSubmission(editor, editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText,
      editSource?.context === store.context ? editSource.id : undefined);
  };
  const sendButton = '[data-testid="send-button"], #composer-submit-button[type="submit"]';
  const recordSubmission = (input: HTMLElement): void => {
    // The text only confirms the next mounted bubble. Drafts are not indexed,
    // exported or written to storage.
    adapter.noteSubmission(input instanceof HTMLTextAreaElement ? input.value : input.innerText);
  };
  document.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('button');
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true' ||
      button.matches('[data-testid="stop-button"]')) return;
    if (button.matches(editButton) || /^(?:Edit(?: message)?|編輯(?:訊息)?)$/iu.test(button.getAttribute('aria-label') ?? '')) {
      const id = adapter.editSource(button);
      editSource = id ? { id, context: store.context } : undefined;
      return;
    }
    const scope = button.closest(editScope);
    if (scope && (button.matches('[data-testid="send-button"], [data-testid="edit-submit-button"]') ||
      /^(?:Send|Send message|Save & Submit|送出|傳送|儲存並送出)$/iu.test((button.getAttribute('aria-label') || button.textContent || '').trim()))) {
      const editor = scope.querySelector<HTMLElement>(editInput);
      if (editor) { recordEdit(editor); return; }
    }
    if (!button.matches(sendButton)) return;
    const editor = (button.form ?? button.closest('form'))?.querySelector<HTMLElement>(composer)
      ?? document.querySelector<HTMLElement>(composer);
    if (editor) recordSubmission(editor);
  }, { capture: true, signal: events.signal });
  document.addEventListener('keydown', event => {
    if (!event.isTrusted || event.key !== 'Enter' || event.isComposing || event.keyCode === 229 ||
      event.defaultPrevented || event.repeat || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const editor = event.target instanceof Element ? event.target.closest<HTMLElement>(composer) : null;
    if (editor) recordSubmission(editor);
    else if (event.target instanceof HTMLElement && event.target.matches(editInput) && event.target.closest(editScope)) recordEdit(event.target);
  }, { capture: true, signal: events.signal });
  document.addEventListener('submit', event => {
    if (event.isTrusted && event.target instanceof HTMLFormElement && event.target.closest(editScope)) {
      const editor = event.target.querySelector<HTMLElement>(editInput);
      if (editor) recordEdit(editor);
    }
  }, { capture: true, signal: events.signal });
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'input']) document.addEventListener(type, event => {
    if (type === 'keydown' && !cancelsNavigation(event as KeyboardEvent)) return;
    if (!event.isTrusted || event.composedPath().includes(host)) return;
    navigationRequest++;
    locatedPrompt = null;
    if (navigationPending || navigator.state === 'loading') cancel();
  }, { capture: true, passive: true, signal: events.signal });
  input.addEventListener('input', () => { query = input.value; render(); }, { signal: events.signal });
  document.addEventListener('keydown', event => {
    if (!event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.key.toLowerCase() !== 'o' ||
      event.repeat || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    const editing = event.composedPath().some(target => target instanceof HTMLElement &&
      (target.isContentEditable || target.matches('input, textarea, select, [role~="textbox"], [role~="combobox"]')));
    if (editing) return;
    event.preventDefault(); event.stopPropagation(); setExpanded(true);
  }, { capture: true, signal: events.signal });
  shadow.addEventListener('keydown', event => {
    const key = event as KeyboardEvent;
    if (key.key === 'Escape') { key.preventDefault(); cancel(); setExpanded(false); }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key.key) || key.target === input) return;
    const choices = [...list.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const index = choices.indexOf(shadow.activeElement as HTMLButtonElement);
    const next = key.key === 'Home' ? 0 : key.key === 'End' ? choices.length - 1 : Math.max(0, Math.min(choices.length - 1, index + (key.key === 'ArrowDown' ? 1 : -1)));
    if (choices[next]) { key.preventDefault(); choices[next].focus(); }
  }, { signal: events.signal });
  input.addEventListener('keydown', event => { if (event.key === 'ArrowDown' || event.key === 'Enter') { event.preventDefault(); list.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); } }, { signal: events.signal });
  function dispose(): void {
    if (!alive) return;
    void persistence.flush().catch(() => {}); persistence.dispose(); restoreToken++;
    alive = false; observation.stop(); cancel(); events.abort(); observer.disconnect(); clearTimeout(refreshTimer); clearInterval(routeTimer);
    if (listFrame !== undefined) cancelAnimationFrame(listFrame);
    if (currentFrame !== undefined) cancelAnimationFrame(currentFrame);
    browser.runtime.onMessage.removeListener(runtimeListener); port?.disconnect(); port = null; adapter.dispose(); store.reset(); host.remove();
    delete world.__chatgptToc;
  }
  panel.hidden = true; back.disabled = true; stop.hidden = true; status.textContent = labels.idle; toggle.setAttribute('aria-expanded', 'false');
  refresh();
  void resumeNativeJump();
  void browser.runtime.sendMessage({ kind: 'settings:get' }).then((value: unknown) => { if (alive && uiRevision === 0) setExpanded(validSettings(value) ? value.expanded : DEFAULT_SETTINGS.expanded, false, false); }).catch(() => {});
  return { show: () => setExpanded(true), dispose };
}
