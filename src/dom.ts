import { IndexStore, type Entry, type NavigationAdapter, type Position, type Snapshot } from './core';
import { FIXTURE, BATCH_PAGES } from './config';
import { requestPageBatch } from './page-batch';
import { readTurns } from './turns';
import { estimateRankTop, HeightLedger } from './geometry';
import { CollectionBoundaryWitness, type BoundaryStatus } from './collection-policy';
import { textVersion, type TurnLayout } from './native-navigation';
import type { HistorySnapshot } from './history';
export type Direction = 'older' | 'newer';
type ReportMotion = (phase: 'jump' | 'search', direction: Direction | null) => void;
type MountedWindow = { node: HTMLElement; ids: string[] }[];
type Jump = { method: 'message-anchor' | 'measured-jump' | 'rank-jump' | 'renderer-row' | 'history-page' | 'history-range' | 'neighbor-edge'; top: number };
type RankProbe = { root: HTMLElement; extent: number; width: number; height: number; samples: Map<string, number>; requests: number[] };
type RenderReport = {
  state: 'off' | 'ready' | 'unavailable' | 'paging' | 'range' | 'geometry';
  queries: number; pages: number; corrections: number; firstAlignmentMs?: number; stableMs?: number;
  batch?: 'active' | 'disabled' | 'expired';
};
const turnScopeSelector = '[data-testid^="conversation-turn-"], [data-turn-id][data-turn], [data-turn-key]';
const mountSelector = turnScopeSelector + ', [data-user-message-bubble], [data-message-author-role="user"], [data-conversation-role="user"]';
const clampScrollTop = (root: HTMLElement, top: number): number => Math.max(0, Math.min(top, root.scrollHeight - root.clientHeight));
const promptText = (value: string): string => value.normalize('NFC').replace(/\s+/g, ' ').trim();
// Hidden documents can delay even a 16ms mount check by seconds. Ask the
// extension event page for a single wake-up, retaining a local fallback.
// Neither the timer reply nor a visibility change proves progress.
function scheduleNavigationCheck(callback: () => void, delay: number): () => void {
  const due = performance.now() + delay;
  let active = true;
  const cancel = () => {
    active = false;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', reschedule);
  };
  const fire = () => {
    if (!active) return;
    cancel();
    callback();
  };
  let timer = setTimeout(fire, delay);
  function reschedule(): void {
    const remaining = Math.max(0, Math.ceil(due - performance.now()));
    if (!document.hidden) {
      clearTimeout(timer);
      timer = setTimeout(fire, remaining);
      return;
    }
    const ms = Math.max(16, remaining);
    void browser.runtime.sendMessage({ kind: 'navigation:wait', ms })
      .then(reply => { if (reply === true) fire(); }).catch(() => {});
  }
  document.addEventListener('visibilitychange', reschedule);
  if (document.hidden) reschedule();
  return cancel;
}

export interface LoadReport { phase: 'scan' | 'jump' | 'head'; added: number; steps: number; }
type Attempt = { method: string; before: number; requested: number; after: number; heightBefore: number; heightAfter: number; scrollEvents: number; replaced: boolean;
  scrollHint?: boolean; boundary?: BoundaryStatus };
export class DomAdapter implements NavigationAdapter {
  nodes = new Map<string, HTMLElement>();
  private layoutScan?: ReturnType<typeof readTurns>;
  private layoutTurns(): ReturnType<typeof readTurns> {
    return this.layoutScan ?? readTurns(undefined, 'layout');
  }
  private transient = new WeakMap<HTMLElement, string>();
  private serial = 0;
  private lastContext = '';
  private submission: { context: string; epoch: number; tail: string; text: string; until: number } | null = null;
  private edit: { epoch: number; previous: string; scope: HTMLElement; key: string | null; text: string; until: number } | null = null;
  private editSources = new WeakMap<HTMLElement, string>();
  private observedScroll: HTMLElement | null = null;
  private disputedUserIds = new Set<string>();
  private rawUserIds = new WeakMap<HTMLElement, string>();
  private promptRecognition = { parsed: 0, disputed: 0, stable: 0, mountedOnly: 0 };
  private routeStale = new WeakMap<HTMLElement, string>();
  private highlightCleanup: (() => void) | null = null;
  private returnWitness: Position | null = null;
  private loadDirection: Direction | null = null;
  private loadSignal: AbortSignal | null = null;
  private unconfirmedDirection: Direction = 'older';
  private reversedUnconfirmed = false;
  private hintEpoch = -1;
  private geometry = new HeightLedger();
  private geometryRoot: HTMLElement | null = null;
  private triedMeasuredJump = false;
  private triedMessageAnchor = false;
  private rankProbe: RankProbe | 'done' | null = null;
  private history: { epoch: number; ids: string[]; prefix: string; ranks: Map<string, number>; owners: Map<string, string>; requestedTurns?: number } | null = null;
  private renderer: RenderReport = { state: 'off', queries: 0, pages: 0, corrections: 0 };
  private navigationStarted = 0;
  private pageHead: { root: HTMLElement; extent: number; rank: number } | null = null;
  private lastHead: { root: HTMLElement; extent: number; rank: number; batch?: number } | null = null;
  private triedRow = false;
  private retriedPage = false;
  private lastLayoutPage = -1;
  private batchRequested = false;
  private triedNeighbor = false;
  private pagedExtent = -1;
  private adjacent = new Map<string, string>();
  private answerPrompts = new Map<string, string>();
  private collection: { waitMs: number; hiddenEdge?: { root: HTMLElement; signature: string }; boundary: CollectionBoundaryWitness; lastRenderActivity: number; anchor?: { root: HTMLElement; signature: string } } | null = null;
  private lastAttempt: Attempt | null = null;
  private retriedEviction = false;
  private timings: { hidden: boolean; method: string; ms: number; outcome: string }[] = [];
  declare onStep?: () => void;
  private recordTiming(method: string, started: number, outcome: string): void {
    if (this.timings.length === 16) this.timings.shift();
    this.timings.push({ hidden: document.hidden, method, ms: Math.round(performance.now() - started), outcome });
    LIVE_TEST: this.onStep?.();
  }
  private lastGap: { root: HTMLElement; older: string; newer: string; top: number } | null = null;
  lastLoadReport: LoadReport = { phase: 'scan', added: 0, steps: 0 };
  constructor(private store: IndexStore, private refresh: (direction?: Direction) => void,
    private observe?: (kind: string, id?: string) => void, private reportMotion?: ReportMotion) {}
  read(): Snapshot {
    const context = location.origin + location.pathname;
    // A fresh chat receives /c/id after its first prompt; those same nodes are
    // part of the new chat. Only a previous conversation can leave stale turns.
    if (this.lastContext && context !== this.lastContext && /\/c\/[^/]+/.test(new URL(this.lastContext).pathname))
      for (const [id, node] of this.nodes) this.routeStale.set(node, this.rawUserIds.get(node) ?? id);
    if (context !== this.lastContext) {
      this.disputedUserIds.clear(); this.submission = null; this.edit = null; this.editSources = new WeakMap(); this.observedScroll = null;
    }
    this.lastContext = context;
    const entries: Entry[] = [], nodes = new Map<string, HTMLElement>();
    const main = document.querySelector('main') ?? document.body;
    // Share one parse for this refresh (merge, geometry, list and frontier).
    // Never carry it across asynchronous work or reuse it as final ID proof.
    const scan = this.layoutScan = readTurns(undefined, 'layout');
    queueMicrotask(() => { if (this.layoutScan === scan) this.layoutScan = undefined; });
    const turns = scan.filter(turn => {
      const stale = this.routeStale.get(turn.node);
      return (!turn.stableId || context !== this.store.context || !this.store.isRetired(turn.stableId)) &&
        (stale === undefined || stale !== (turn.stableId ?? this.transient.get(turn.node)));
    });
    let submittedEdit: Snapshot['submittedEdit'];
    const edit = this.edit;
    if (edit && (edit.epoch !== this.store.epoch || performance.now() > edit.until)) this.edit = null;
    else if (edit) {
      const previous = this.store.entries.find(entry => entry.id === edit.previous);
      const replacement = turns.find(turn => {
        if (!turn.stableId || turn.role !== 'user' || promptText(turn.text) !== edit.text ||
          !previous || promptText(previous.text) === edit.text ||
          turn.stableId !== edit.previous && this.store.canSeek(turn.stableId)) return false;
        const scope = this.shell(turn.node);
        const key = scope.getAttribute('data-turn-key') ?? scope.getAttribute('data-turn-id') ?? scope.getAttribute('data-testid');
        // A replacement often gets a new key and DOM node. In that case edit
        // confirmation requires the old editor to have closed and its typed body
        // to be the final prompt on the new branch.
        return scope === edit.scope || !!edit.key && key === edit.key ||
          (!edit.scope.isConnected && turn === turns.filter(item => item.role === 'user').at(-1));
      });
      if (replacement?.stableId) {
        const id = replacement.stableId;
        submittedEdit = { epoch: edit.epoch, previous: edit.previous, replacement: id };
        this.disputedUserIds.delete(id);
        for (let i = turns.length - 1; i >= 0; i--) {
          const candidate = turns[i];
          if (candidate !== replacement && candidate.role === 'user' &&
            (candidate.stableId === id || candidate.stableId === edit.previous)) turns.splice(i, 1);
        }
      }
    }
    const usersByIdentity = new Map<string, string>();
    for (const turn of turns) if (turn.role === 'user' && turn.stableId) {
      const previous = usersByIdentity.get(turn.stableId);
      if (previous !== undefined && previous !== turn.text) this.disputedUserIds.add(turn.stableId);
      usersByIdentity.set(turn.stableId, turn.text);
    }
    const disputed = new Set<string>();
    let parsed = 0;
    for (const { node, role, stableId: rawId, slot, text } of turns) {
      const conflict = role === 'user' && !!rawId && this.disputedUserIds.has(rawId);
      if (role === 'user') {
        parsed++;
        if (rawId) this.rawUserIds.set(node, rawId);
        else this.rawUserIds.delete(node);
      }
      if (conflict) disputed.add(rawId!);
      const stableId = conflict ? null : rawId;
      let id = stableId;
      if (!id) { id = this.transient.get(node) ?? `transient-${++this.serial}`; this.transient.set(node, id); }
      this.routeStale.delete(node);
      // Keep identical renderer copies as one row. If an assistant briefly
      // carries the same ID, prefer the user node for the prompt directory.
      if (nodes.has(id) && (role !== 'user' || entries.some(entry => entry.id === id))) continue;
      nodes.set(id, node);
      if (role === 'user') {
        if (stableId) this.editSources.set(this.shell(node), id);
        entries.push({ id, text, stable: !!stableId, ...(slot ? { slot } : {}) });
      }
    }
    // Slots renumber during normal history loading. Version/order witnesses live
    // in IndexStore across unmounts; neither slots nor assistant placeholders
    // prove a branch switch.
    this.nodes = nodes;
    // Only the compiled localhost fixture has a trusted synthetic branch identity.
    const branch = FIXTURE ? main.getAttribute('data-fixture-branch') : null;
    this.promptRecognition = { parsed, disputed: disputed.size,
      stable: entries.filter(entry => entry.stable).length, mountedOnly: entries.filter(entry => !entry.stable).length };
    let submittedAppend: Snapshot['submittedAppend'];
    const pending = this.submission, newest = entries[entries.length - 1];
    if (pending && (pending.epoch !== this.store.epoch || pending.context !== context ||
      branch !== this.store.branch || performance.now() > pending.until)) this.submission = null;
    else if (pending && newest?.stable && !this.store.canSeek(newest.id) && promptText(newest.text) === pending.text) {
      submittedAppend = { epoch: pending.epoch, after: pending.tail, id: newest.id };
      // Do not consume on read alone: a persistence probe may read without merging.
    } else if (pending && newest && newest.id !== pending.tail && newest.stable &&
      this.store.canSeek(newest.id) && promptText(newest.text) === pending.text) this.submission = null;
    const firstTurn = turns[0], firstPrompt = entries[0];
    let observedHeadId: string | undefined;
    if (firstTurn?.role === 'user' && firstPrompt?.stable && firstTurn.stableId === firstPrompt.id) {
      const root = this.scroller(firstTurn.node);
      if (root.contains(firstTurn.node) && root.scrollTop <= 2 && root.scrollHeight > root.clientHeight + 2) {
        const viewport = this.viewport(root), rect = firstTurn.node.getBoundingClientRect();
        // A loaded window midway down the conversation cannot supply a head.
        if (rect.height > 0 && rect.top >= viewport.top - 2 && rect.top < viewport.bottom &&
          !this.boundaryLoading(root, viewport)) observedHeadId = firstPrompt.id;
      }
    }
    let observedTailId: string | undefined;
    const lastTurn = turns.at(-1);
    const lastPrompt = newest?.stable ? nodes.get(newest.id) : undefined;
    if (lastTurn && newest?.stable && lastPrompt && (lastTurn.node === lastPrompt || lastTurn.role === 'assistant')) {
      const root = this.scroller(lastTurn.node);
      if (root.contains(lastPrompt) && root.contains(lastTurn.node) && root.scrollHeight > root.clientHeight + 2 &&
        root.scrollHeight - root.clientHeight - root.scrollTop <= 2) {
        // The last answer can still be visible after its prompt has scrolled out.
        const promptRect = lastPrompt.getBoundingClientRect();
        const viewport = this.viewport(root), rect = this.shell(lastTurn.node).getBoundingClientRect();
        if (promptRect.width > 0 && promptRect.height > 0 && rect.width > 0 && rect.height > 0 &&
          rect.bottom > viewport.top && rect.top < viewport.bottom &&
          !this.boundaryLoading(root, viewport)) observedTailId = newest.id;
      }
    }
    return { entries, context, branch, disputedUserIds: new Set(this.disputedUserIds), submittedAppend, submittedEdit, observedHeadId, observedTailId };
  }
  readRemoved(records: MutationRecord[]): Entry[][] {
    const groups: Entry[][] = [];
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (record.type !== 'childList' || !target?.closest('main') || target.closest('aside, nav, form, [role="textbox"], [contenteditable="true"], #chatgpt-toc-root')) continue;
      for (const root of record.removedNodes) {
        if (!(root instanceof HTMLElement) || root.matches('aside, nav, form, [role="textbox"], [contenteditable="true"]')) continue;
        const entries = readTurns([root], 'layout').filter(e => e.role === 'user' && e.stableId && !this.store.isRetired(e.stableId) &&
          this.routeStale.get(e.node) !== e.stableId && !this.disputedUserIds.has(e.stableId) &&
          !this.store.entries.some(known => known.id === e.stableId) &&
          !this.store.quarantine.some(group => group.entries.some(known => known.id === e.stableId)))
          .map(e => ({ id: e.stableId!, text: e.text, stable: true, ...(e.slot ? { slot: e.slot } : {}) }));
        if (entries.length) groups.push(entries);
      }
    }
    return groups;
  }
  resetPage(): void {
    this.history = null;
    this.pageHead = this.lastHead = null;
    this.renderer = { state: 'off', queries: 0, pages: 0, corrections: 0 };
    this.routeStale = new WeakMap();
    this.disputedUserIds.clear();
    this.submission = null;
    this.observedScroll = null;
    this.collection = null;
    this.lastAttempt = null; this.timings = [];
    this.geometry.reset();
    this.adjacent.clear();
    this.hintEpoch = this.store.epoch;
  }
  noteEditSubmission(editor: HTMLElement, text: string, previousHint?: string): void {
    const scope = editor.closest<HTMLElement>(turnScopeSelector);
    const previous = scope && (this.editSources.get(scope) ?? previousHint);
    const normalized = promptText(text);
    if (!scope || !previous || !this.store.canSeek(previous) || !normalized || normalized.length > 100_000 ||
      this.store.context !== location.origin + location.pathname) return;
    this.edit = { epoch: this.store.epoch, previous, scope, text: normalized, until: performance.now() + 30_000,
      key: scope.getAttribute('data-turn-key') ?? scope.getAttribute('data-turn-id') ?? scope.getAttribute('data-testid') };
  }
  editSource(control: HTMLElement): string | undefined {
    const scope = control.closest<HTMLElement>(turnScopeSelector);
    return scope ? this.editSources.get(scope) : undefined;
  }
  noteSubmission(text: string): void {
    this.submission = null;
    const context = location.origin + location.pathname;
    const tail = this.store.knownStableTail(), normalized = promptText(text);
    if (!tail || !normalized || normalized.length > 100_000 || this.store.context !== context ||
      !this.canLocate(tail)) return;
    const lastMountedUser = [...this.nodes.keys()].reverse().find(id => this.store.mounted.has(id));
    if (lastMountedUser !== tail) return;
    this.submission = { context, epoch: this.store.epoch, tail, text: normalized, until: performance.now() + 30_000 };
  }
  notePageScroll(target: EventTarget | null): void {
    if (!(target instanceof HTMLElement) || !target.isConnected ||
      target.closest('aside, nav, form, #chatgpt-toc-root') ||
      target.scrollHeight <= target.clientHeight + 2 || target.clientHeight <= 100 ||
      ![...this.nodes.values()].some(node => node !== target && target.contains(node))) return;
    // The actual moving ancestor is better evidence than CSS or a global main.
    this.observedScroll = target;
  }
  currentDirection(): Direction | undefined { return this.loadSignal && !this.loadSignal.aborted ? this.loadDirection ?? undefined : undefined; }
  mounted(id: string): boolean {
    const node = this.nodes.get(id), rect = node?.getBoundingClientRect();
    return this.store.context === location.origin + location.pathname && !!node?.isConnected &&
      !!rect && rect.width > 0 && rect.height > 0 &&
      !node.closest('[hidden], [inert], [aria-hidden="true"]');
  }
  private matchesPrompt(id: string, expected: Entry, turn: ReturnType<typeof readTurns>[number]): boolean {
    return turn.role === 'user' && turn.node.isConnected && this.nodes.get(id) === turn.node &&
      expected.text === turn.text && (expected.stable ? turn.stableId === id : this.transient.get(turn.node) === id);
  }
  canLocate(id: string): boolean {
    if (!this.mounted(id)) return false;
    const expected = this.store.entries.find(e => e.id === id);
    return !!expected && readTurns(undefined, 'layout').some(turn => this.matchesPrompt(id, expected, turn));
  }
  locatableIds(): Set<string> {
    const ids = new Set<string>();
    if (this.store.context !== location.origin + location.pathname) return ids;
    const expected = new Map(this.store.entries.map(entry => [entry.id, entry]));
    for (const turn of this.layoutTurns()) {
      for (const id of [turn.stableId, this.transient.get(turn.node)]) {
        const entry = id ? expected.get(id) : undefined;
        if (id && entry && this.matchesPrompt(id, entry, turn)) ids.add(id);
      }
    }
    return ids;
  }
  nearestVisiblePrompt(root = this.scroller(this.nodes.values().next().value)): string | undefined {
    const viewport = this.viewport(root);
    let choice: string | undefined, distance = Infinity;
    for (const [id, node] of this.nodes) if (this.store.mounted.has(id) && node.isConnected && root.contains(node)) {
      const rect = node.getBoundingClientRect();
      if (rect.height <= 0 || rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
      const next = Math.abs(rect.top - viewport.top);
      if (next < distance) { distance = next; choice = id; }
    }
    return choice;
  }
  private scroller(node?: HTMLElement): HTMLElement {
    // A marker can be an outer shell rather than the moving viewport. Resolve
    // the nearest live, scrollable ancestor of actual turns before global roots.
    // A turn ancestor with overflow:hidden can also be a programmatic viewport.
    const candidates = new Set<HTMLElement>();
    const turnNodes = [...this.nodes.values()].filter(turn => turn.isConnected);
    const observed = this.observedScroll;
    if (observed?.isConnected && observed.scrollHeight > observed.clientHeight + 2 &&
      (node?.isConnected ? observed.contains(node) : turnNodes.some(turn => observed.contains(turn)))) return observed;
    const anchors = [node, ...turnNodes, ...document.querySelectorAll<HTMLElement>('main')];
    for (const anchor of anchors) if (anchor?.isConnected) for (let current: HTMLElement | null = anchor; current; current = current.parentElement) candidates.add(current);
    for (const root of document.querySelectorAll<HTMLElement>('[data-scroll-root]'))
      if (root.querySelector('main') || root.closest('main')) candidates.add(root);
    let stationary: HTMLElement | null = null;
    const scrollable: HTMLElement[] = [], hidden: HTMLElement[] = [];
    for (const current of candidates) {
      const rect = current.getBoundingClientRect(), overflow = getComputedStyle(current).overflowY;
      if (current.clientHeight <= 100 || rect.height <= 100 || rect.bottom <= 0 || rect.top >= innerHeight ||
        !(/auto|scroll/.test(overflow) || overflow === 'hidden')) continue;
      if (current.scrollHeight > current.clientHeight + 2) {
        if (overflow !== 'hidden' || current.hasAttribute('data-scroll-root')) scrollable.push(current);
        else if (current !== document.body && current !== document.documentElement &&
          !current.closest('aside, nav, form, [data-testid^="conversation-turn-"], [data-turn-id][data-turn], [data-turn-key]') &&
          turnNodes.some(turn => turn !== current && current.contains(turn))) hidden.push(current);
      }
      if (current.hasAttribute('data-scroll-root')) stationary ??= current;
    }
    const ownsTurn = (root: HTMLElement) => (node?.isConnected ? root.contains(node) : turnNodes.some(turn => root.contains(turn)));
    const outsideTurn = (root: HTMLElement) => !root.closest('[data-testid^="conversation-turn-"], [data-turn-id][data-turn], [data-turn-key]');
    return scrollable.find(root => root.hasAttribute('data-scroll-root') && ownsTurn(root)) ??
      scrollable.find(root => outsideTurn(root) && ownsTurn(root)) ??
      hidden.find(ownsTurn) ??
      (!turnNodes.length ? scrollable.find(outsideTurn) : undefined) ??
      stationary ?? document.scrollingElement as HTMLElement ?? document.documentElement;
  }
  remember(): void {
    if (this.hintEpoch !== this.store.epoch) {
      this.history = null;
      this.pageHead = this.lastHead = null;
      this.renderer = { state: 'off', queries: 0, pages: 0, corrections: 0 };
      this.geometry.reset(); this.geometryRoot = null; this.adjacent.clear(); this.answerPrompts.clear();
      this.collection = null; this.hintEpoch = this.store.epoch;
    }
    const scroller = this.scroller(this.nodes.values().next().value);
    const top = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop;
    const turns = this.layoutTurns().filter(turn => turn.node.isConnected && scroller.contains(turn.node))
      .map(turn => ({ ...turn, rect: turn.node.getBoundingClientRect() }));
    let previous: typeof turns[number] | undefined;
    const measured = turns.flatMap(turn => {
      const { stableId: id, role, rect } = turn;
      // Learn the answer's prompt while those two turns coexist. A distant
      // mounted prompt (or an intervening unresolved turn) gives no witness.
      if (id && role === 'assistant' && previous?.role === 'user' && previous.stableId &&
        this.nodes.get(id) === turn.node && this.nodes.get(previous.stableId) === previous.node &&
        this.store.canSeek(previous.stableId) && rect.width > 0 && rect.height > 0 && previous.rect.height > 0) {
        const gap = rect.top - previous.rect.bottom;
        const slot = Number(turn.slot?.match(/^conversation-turn-(\d+)$/)?.[1]);
        const promptSlot = Number(previous.slot?.match(/^conversation-turn-(\d+)$/)?.[1]);
        if (gap >= -2 && gap <= Math.max(100, scroller.clientHeight * .35) &&
          (!Number.isFinite(slot) || !Number.isFinite(promptSlot) || slot === promptSlot + 1 || this.shell(previous.node) === this.shell(turn.node)) &&
          (this.answerPrompts.has(id) || this.answerPrompts.size < 5000)) this.answerPrompts.set(id, previous.stableId);
      }
      previous = turn;
      return id ? [{ id, role, y: scroller.scrollTop + rect.top - top, height: rect.height }] : [];
    });
    if (!measured.length) return;
    if (this.geometryRoot !== scroller) {
      this.geometry.reset();
      this.geometryRoot = scroller;
    }
    // With confirmed global order, preserve adjacent spans across gappy windows
    // and pinned tail turns. While order is ambiguous, record local DOM pairs;
    // an inserted ID invalidates their successor until both endpoints coexist.
    this.geometry.observe(measured, this.store.ordered ? this.store.entries.map(e => e.id)
      : measured.filter(t => t.role === 'user').map(t => t.id), scroller.clientWidth);
  }
  // importHistory has already checked the path, IDs and on-screen prompt text.
  // Keep only the ID relationships in this page, never server content or pixels.
  bindHistory(snapshot: HistorySnapshot): void {
    const ids = this.store.entries.filter(e => e.stable).map(e => e.id);
    const prefix = ids[0].slice(0, -snapshot.entries[0].id.length);
    const ranks = new Map(snapshot.entries.map((e,i) => [e.id,i]));
    const owners = new Map<string,string>();
    let owner: string | undefined;
    for (const message of snapshot.messages) {
      if (message.role === 'user') owner = prefix + message.id;
      else if (owner) owners.set(message.id, owner);
    }
    this.history = { epoch: this.store.epoch, ids, prefix, ranks, owners, requestedTurns: snapshot.requestedTurns };
  }
  begin(waitMs?: number, trusted = false, started = performance.now(), batch = false): void {
    this.batchRequested = trusted && batch;
    this.navigationStarted = started;
    this.renderer = { state: trusted && this.history ? 'ready' : 'off', queries: 0, pages: 0, corrections: 0 };
    this.pageHead = this.lastHead = null; this.triedRow = this.triedNeighbor = false; this.pagedExtent = -1;
    this.retriedPage = false; this.lastLayoutPage = -1;
    this.unconfirmedDirection = 'older'; this.reversedUnconfirmed = false;
    this.lastGap = null; this.triedMeasuredJump = false; this.triedMessageAnchor = false; this.rankProbe = null;
    this.retriedEviction = false; this.timings = [];
    this.lastAttempt = null; this.lastLoadReport = { phase: waitMs !== undefined ? 'head' : 'scan', added: 0, steps: 0 };
    this.collection = waitMs !== undefined ? { waitMs, boundary: new CollectionBoundaryWitness(), lastRenderActivity: -Infinity } : null;
  }
  visibilityChanged(): void {
    if (!this.collection) return;
    this.collection.boundary.reset();
    if (this.lastAttempt?.boundary) this.lastAttempt.boundary.stableMs = 0;
  }
  get headQuietMs(): number {
    return this.collection && this.lastAttempt?.boundary?.physical && !document.hidden
      ? this.lastAttempt.boundary.stableMs : 0;
  }
  get collectionWaitExpired(): boolean { return this.collection !== null && this.headQuietMs >= this.collection.waitMs; }
  diagnostic() {
    const root = this.scroller(this.nodes.values().next().value);
    return { scroll: { tag: root.tagName, marked: root.hasAttribute('data-scroll-root'), overflow: getComputedStyle(root).overflowY,
      client: root.clientHeight, width: root.clientWidth, height: root.scrollHeight, top: root.scrollTop, connected: root.isConnected },
      renderer: this.renderer, prompts: { ...this.promptRecognition }, geometry: this.geometry.diagnostic(), adjacentWitnesses: this.adjacent.size,
      collection: this.collection ? 'head' : null, load: this.lastLoadReport, lastAttempt: this.lastAttempt, timings: this.timings };
  }
  private top(node: HTMLElement): number {
    const scroller = this.scroller(node);
    return scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop;
  }
  private scrollConversation(root: HTMLElement, requested: number, reportJump = false): void {
    const top = clampScrollTop(root, requested);
    if (!root.isConnected) return;
    const delta = top - root.scrollTop;
    if (reportJump) this.reportMotion?.('jump', delta <= -1 ? 'older' : delta >= 1 ? 'newer' : null);
    if (Math.abs(delta) < 1) return;
    // ChatGPT can keep following the bottom after a programmatic scroll. The
    // upward wheel hint lets its conversation listener leave that mode first.
    if (top < root.scrollTop && root.scrollHeight - root.clientHeight - root.scrollTop <= 2) {
      root.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true, composed: true }));
    }
    if (root.isConnected) root.scrollTo({ top, behavior: 'instant' });
  }
  private viewport(scroller: HTMLElement): { top: number; bottom: number } {
    if (scroller === document.scrollingElement) return { top: 0, bottom: innerHeight };
    const top = scroller.getBoundingClientRect().top + scroller.clientTop;
    return { top: Math.max(0, top), bottom: Math.min(innerHeight, top + scroller.clientHeight) };
  }
  private promptPlacement(root: HTMLElement, node: HTMLElement) {
    const viewport = this.viewport(root), rect = node.getBoundingClientRect();
    const padding = getComputedStyle(root).scrollPaddingTop;
    const amount = Number.parseFloat(padding) || 0;
    const paddedTop = viewport.top + (padding.endsWith('%') ? root.clientHeight * amount / 100 : amount);
    let visibleTop = viewport.top;
    const header = document.querySelector<HTMLElement>('#page-header, [data-testid="conversation-header"]');
    if (header && !header.contains(node) && /^(fixed|sticky)$/.test(getComputedStyle(header).position)) {
      const cover = header.getBoundingClientRect();
      if (cover.left < rect.right && cover.right > rect.left && cover.top <= paddedTop + 2 && cover.bottom < viewport.bottom)
        visibleTop = Math.max(visibleTop, cover.bottom);
    }
    const top = Math.max(visibleTop, paddedTop);
    return { rect, visibleTop, visibleBottom: viewport.bottom, requested: clampScrollTop(root, root.scrollTop + rect.top - top) };
  }
  async capture(signal?: AbortSignal): Promise<Position | null> {
    const candidates = [...this.nodes].filter(([id, node]) => !id.startsWith('transient-') && node.isConnected && node.getBoundingClientRect().bottom > Math.max(0, this.top(node)) && node.getBoundingClientRect().top < Math.min(innerHeight, this.scroller(node).getBoundingClientRect().bottom));
    candidates.sort((a, b) => Math.abs(a[1].getBoundingClientRect().top) - Math.abs(b[1].getBoundingClientRect().top));
    const candidate = candidates[0];
    if (!candidate) return null;
    const turns = readTurns();
    const index = turns.findIndex(e => e.stableId === candidate[0] && e.node === candidate[1]);
    const turn = turns[index];
    if (!turn) return null;
    const anchorId = turns.slice(0, index + 1).reverse().find(e => e.role === 'user' && e.stableId && this.canLocate(e.stableId))?.stableId ?? undefined;
    const context = location.origin + location.pathname, epoch = this.store.epoch;
    const position = { id: candidate[0], offset: candidate[1].getBoundingClientRect().top, role: turn.role, version: await textVersion(turn.text), anchorId };
    if (signal?.aborted || context !== location.origin + location.pathname || epoch !== this.store.epoch || !candidate[1].isConnected ||
      !readTurns().some(e => e.stableId === position.id && e.node === candidate[1] && e.role === turn.role && e.text === turn.text)) return null;
    this.returnWitness = position;
    this.remember();
    return position;
  }
  async locate(id: string, signal: AbortSignal): Promise<boolean | 'unstable'> {
    let node = this.nodes.get(id);
    if (signal.aborted || !this.mounted(id) || !node?.isConnected) return false;
    const expected = this.store.entries.find(e => e.id === id);
    const originalNode = node;
    const readTarget = () => readTurns(undefined, expected ? 'layout' : 'full');
    const turn = readTarget().find(e => e.node === node && (expected ? this.matchesPrompt(id, expected, e) : e.stableId === id));
    if (!turn) return false;
    const stillMatches = (e: typeof turn) => e.node === node && e.role === turn.role && e.text === turn.text &&
      (expected && !expected.stable
        ? node === originalNode && e.stableId === turn.stableId && this.matchesPrompt(id, expected, e)
        : e.stableId === id);
    // Returning to an answer needs the captured role and SHA-256 version too.
    const witness = this.returnWitness?.id === id ? this.returnWitness : null;
    if (!expected && !witness) return false;
    const context = location.origin + location.pathname, epoch = this.store.epoch;
    if (witness && (witness.role !== turn.role || witness.version !== await textVersion(turn.text))) return false;
    if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname || !this.mounted(id) ||
      !readTarget().some(stillMatches)) return false;
    let lastWrite = -Infinity, writes = 0;
    const place = (current: HTMLElement): void => {
      const root = this.scroller(current);
      this.observe?.('plugin-locate', id);
      // Align the actual bubble in its conversation viewport. A shared turn
      // wrapper can include part of the answer or unrelated scroll ancestors.
      this.scrollConversation(root, this.promptPlacement(root, current).requested, true);
      this.renderer.firstAlignmentMs ??= Math.round(performance.now() - this.navigationStarted);
      lastWrite = performance.now(); writes++;
    };
    place(node);
    const settleStarted = performance.now();
    let stableSince = settleStarted, layoutSince = settleStarted, signature = '';
    let previousNode: HTMLElement | undefined, previousRoot: HTMLElement | undefined;
    let placed = false;
    const displaced = { anchor: '', root: null as HTMLElement | null, since: 0 };
    // A first alignment can be followed by an entire renderer rebuild. Track
    // identity across replacement nodes and wait for the resulting layout,
    // rather than declaring success while the first mounted window is visible.
    while (performance.now() - settleStarted < 6000) {
      await new Promise<void>(resolve => scheduleNavigationCheck(resolve, 80));
      if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname) return false;
      this.refresh(); node = this.nodes.get(id);
      if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname) return false;
      const now = performance.now();
      if (!node || !this.mounted(id) || !readTarget().some(stillMatches)) {
        // The renderer can evict an aligned prompt and snap to a distant window.
        // Retry once only after another ordered anchor stays visible. Empty or
        // transient rebuilds still get the full settling window.
        if (!this.retriedEviction && expected?.stable && !witness && !this.mounted(id)) {
          const root = this.scroller(this.nodes.values().next().value);
          const ref = this.readingReference(id, root);
          if (!ref || !ref.offset || this.boundaryLoading(root, this.viewport(root))) displaced.root = null;
          else if (displaced.root !== root || displaced.anchor !== ref.anchor) {
            displaced.anchor = ref.anchor; displaced.root = root; displaced.since = now;
          } else if (now - displaced.since >= 240) {
            this.retriedEviction = true;
            this.rankProbe = null;
            this.triedMessageAnchor = false;
            this.triedRow = false;
            if (this.renderer.state === 'geometry') this.renderer.state = 'ready';
            this.recordTiming('align', settleStarted, 'evicted');
            return false;
          }
        }
        stableSince = layoutSince = now; signature = ''; previousNode = previousRoot = undefined;
        continue;
      }
      displaced.root = null;
      const root = this.scroller(node), { rect, visibleTop, visibleBottom, requested } = this.promptPlacement(root, node);
      const next = [root.scrollHeight, root.clientHeight, root.clientWidth,
        Math.round(rect.top), Math.round(rect.height), Math.round(visibleTop)].join(':');
      if (node !== previousNode || root !== previousRoot || next !== signature) {
        stableSince = layoutSince = now; signature = next; previousNode = node; previousRoot = root;
      }
      const aligned = rect.width > 0 && rect.height > 0 && rect.top >= visibleTop - 3 &&
        rect.top < visibleBottom - 3 && Math.abs(requested - root.scrollTop) <= 3;
      if (!aligned) {
        stableSince = now;
        // Let the website finish its own height compensation before issuing
        // another alignment. Recompute from the live node, never cached pixels.
        if (writes < 4 && now - layoutSince >= 240 && now - lastWrite >= 320) place(node);
      } else if (now - stableSince >= 1000) { placed = true; break; }
    }
    this.recordTiming('align', settleStarted, placed ? 'stable' : 'unsettled');
    if (!node || signal.aborted || epoch !== this.store.epoch ||
      context !== location.origin + location.pathname || !this.mounted(id) ||
      (expected && !this.canLocate(id)) || !readTarget().some(stillMatches)) return false;
    if (!placed) return 'unstable';
    this.renderer.stableMs = Math.round(performance.now() - this.navigationStarted);
    this.observe?.('plugin-located-stable', id);
    this.highlightCleanup?.();
    const before = { marker: node.getAttribute('data-toc-located'), owner: node.getAttribute('data-chatgpt-toc-highlight') };
    node.setAttribute('data-toc-located', id); node.setAttribute('data-chatgpt-toc-highlight', id);
    const timer = setTimeout(() => this.highlightCleanup?.(), 1600);
    this.highlightCleanup = () => {
      clearTimeout(timer);
      if (before.owner === null) node.removeAttribute('data-chatgpt-toc-highlight'); else node.setAttribute('data-chatgpt-toc-highlight', before.owner);
      if (before.marker === null) node.removeAttribute('data-toc-located'); else node.setAttribute('data-toc-located', before.marker);
      this.highlightCleanup = null;
    };
    return true;
  }
  async restore(position: Position, signal: AbortSignal): Promise<boolean> {
    const epoch = this.store.epoch, context = location.origin + location.pathname;
    if (await this.locate(position.id, signal) !== true || signal.aborted) return false;
    let node = this.nodes.get(position.id);
    if (!node?.isConnected) return false;
    const turn = readTurns().find(t => t.node === node && t.stableId === position.id);
    if (!turn || (position.role && position.role !== turn.role) || (position.version && position.version !== await textVersion(turn.text))) return false;
    let writes = 0, lastWrite = -Infinity;
    const adjust = (current: HTMLElement): void => {
      const root = this.scroller(current);
      this.scrollConversation(root, root.scrollTop + current.getBoundingClientRect().top - position.offset);
      lastWrite = performance.now(); writes++;
    };
    if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname) return false;
    node = this.nodes.get(position.id);
    if (!node?.isConnected || !readTurns().some(t => t.node === node && t.stableId === position.id && t.role === turn.role && t.text === turn.text)) return false;
    adjust(node);
    const started = performance.now();
    let stableSince = started, stableNode: HTMLElement | null = null, stableRoot: HTMLElement | null = null, stableTop = NaN;
    do {
      await new Promise<void>(resolve => scheduleNavigationCheck(resolve, 80));
      if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname) return false;
      this.refresh();
      if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname) return false;
      node = this.nodes.get(position.id);
      if (!node?.isConnected || !readTurns().some(t => t.node === node && t.stableId === position.id && t.role === turn.role && t.text === turn.text)) {
        stableNode = null; stableRoot = null; stableSince = performance.now(); continue;
      }
      const root = this.scroller(node), top = node.getBoundingClientRect().top, error = Math.abs(top - position.offset);
      if (node !== stableNode || root !== stableRoot || Math.abs(top - stableTop) > 2 || error > 24) stableSince = performance.now();
      stableNode = node; stableRoot = root; stableTop = top;
      if (error <= 24 && performance.now() - stableSince >= 600) return true;
      if (error > 24 && writes < 3 && performance.now() - lastWrite >= 400) { adjust(node); stableSince = performance.now(); }
    } while (performance.now() - started < 2400);
    return false;
  }
  direction(id: string): Direction {
    const confirmed = this.directionHint(id);
    if (confirmed) this.unconfirmedDirection = confirmed;
    return this.unconfirmedDirection;
  }
  reverseUnconfirmed(id: string): boolean {
    if (this.reversedUnconfirmed || this.directionHint(id) !== null) return false;
    this.reversedUnconfirmed = true;
    this.unconfirmedDirection = this.unconfirmedDirection === 'older' ? 'newer' : 'older';
    return true;
  }
  distanceTo(id: string): number | null {
    const reference = this.readingReference(id, this.scroller(this.nodes.values().next().value));
    return reference ? Math.abs(reference.offset) : null;
  }
  private promptFor(id: string): string | undefined {
    if (this.store.mounted.has(id)) return id;
    const learned = this.answerPrompts.get(id);
    if (learned || !this.history || this.history.epoch !== this.store.epoch) return learned;
    const raw = id.replace(/^(?:turn-key|turn|message):assistant:/, '');
    // A shared data-turn-key identifies a whole question and answer group.
    if (id.startsWith('turn-key:assistant:') && this.history.ranks.has(raw)) return this.history.prefix + raw;
    return this.history.owners.get(raw);
  }
  private readingReference(id: string, root: HTMLElement): { anchor: string; offset: number } | null {
    const targetId = this.returnWitness?.id === id ? this.returnWitness.anchorId ?? id : id;
    const viewport = this.viewport(root);
    let reference: { anchor: string; offset: number } | null = null, distance = Infinity;
    for (const [mountedId, node] of this.nodes) {
      if (!node.isConnected || !root.contains(node)) continue;
      const prompt = this.store.mounted.has(mountedId);
      const anchor = this.promptFor(mountedId);
      if (!anchor || !this.store.canSeek(anchor)) continue;
      const rect = (prompt ? node : this.shell(node)).getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
      const offset = !prompt && targetId === anchor ? 0 : this.store.seekOffset(targetId, [anchor]);
      const next = Math.max(0, rect.top - viewport.top);
      if (offset !== null && next < distance) { reference = { anchor, offset }; distance = next; }
    }
    return reference;
  }
  private directionHint(id: string, root = this.scroller(this.nodes.values().next().value)): Direction | null {
    const reference = this.readingReference(id, root);
    return reference ? reference.offset <= 0 ? 'older' : 'newer' : null;
  }
  private shell(node: HTMLElement): HTMLElement {
    return node.closest<HTMLElement>(turnScopeSelector) ?? node;
  }
  private frontier(root: HTMLElement): MountedWindow {
    const shells = new Map<HTMLElement, string[]>();
    for (const turn of this.layoutTurns()) if (turn.stableId && turn.node.isConnected) {
      const shell = this.shell(turn.node);
      if (!root.contains(shell) || shell.getBoundingClientRect().height <= 0) continue;
      const ids = shells.get(shell) ?? []; ids.push(turn.stableId); shells.set(shell, ids);
    }
    const windows: { node: HTMLElement; ids: string[] }[][] = [];
    let previous: HTMLElement | null = null;
    for (const [node, ids] of shells) {
      const rect = node.getBoundingClientRect(), before = previous?.getBoundingClientRect();
      // Slots are only local continuity hints, never message identity or proof
      // of complete history. Large spacers and skipped slots split pinned tails.
      const slot = Number(node.getAttribute('data-testid')?.match(/^conversation-turn-(\d+)$/)?.[1]);
      const prevSlot = Number(previous?.getAttribute('data-testid')?.match(/^conversation-turn-(\d+)$/)?.[1]);
      const split = !before || rect.top - before.bottom > Math.max(100, root.clientHeight * .35) ||
        (Number.isFinite(slot) && Number.isFinite(prevSlot) && slot > prevSlot + (previous ? shells.get(previous)?.length ?? 1 : 1));
      if (split) windows.push([]);
      windows[windows.length - 1].push({ node, ids }); previous = node;
    }
    const userIds = new Set(this.store.entries.filter(e => e.stable).map(e => e.id));
    const users = (window: typeof windows[number]) => window.flatMap(item => item.ids).filter(id => userIds.has(id));
    // Remember only physically continuous local user pairs. A later large
    // layout gap can then be crossed using its live mounted neighbor, while a
    // disjoint pinned tail never supplies this witness in a cold conversation.
    for (const window of windows) {
      const ids = users(window);
      for (let i = 1; i < ids.length; i++) if (this.adjacent.has(ids[i - 1]) || this.adjacent.size < 5000) this.adjacent.set(ids[i - 1], ids[i]);
    }
    if (this.store.ordered) for (let i = 1; i < windows.length;) {
      const left = users(windows[i - 1]).at(-1), right = users(windows[i])[0];
      const rank = left ? this.store.entries.findIndex(e => e.id === left) : -1;
      if (left && right && this.adjacent.get(left) === right && this.store.entries[rank + 1]?.id === right) {
        windows[i - 1].push(...windows[i]); windows.splice(i, 1);
      } else i++;
    }
    const viewport = this.viewport(root);
    const distance = (window: typeof windows[number]) => Math.min(...window.map(({ node }) => {
      const rect = node.getBoundingClientRect();
      return rect.bottom >= viewport.top && rect.top <= viewport.bottom ? 0 : Math.min(Math.abs(rect.top - viewport.bottom), Math.abs(rect.bottom - viewport.top));
    }));
    windows.sort((a, b) => distance(a) - distance(b));
    return windows[0] ?? [];
  }
  private mountedGap(root: HTMLElement, id: string) {
    const segment = this.store.segments.find(part => part.ordered && part.ids.includes(id));
    if (!segment) return null;
    const rank = segment.ids.indexOf(id);
    // A pinned tail can be far from the active renderer window. A midpoint
    // is useful only when the mounted rows are the target's direct neighbors.
    const olderId = segment.ids[rank - 1], newerId = segment.ids[rank + 1];
    if (!olderId || !newerId || !this.mounted(olderId) || !this.mounted(newerId)) return null;
    const older = this.nodes.get(olderId)!, newer = this.nodes.get(newerId)!;
    if (!root.contains(older) || !root.contains(newer)) return null;
    // Aim between the live turn shells. If their rectangles overlap, their
    // prompt bubbles still bound the gap. Never use a saved pixel coordinate.
    const upper = newer.getBoundingClientRect().top;
    const earlier = older.getBoundingClientRect();
    if (upper <= earlier.bottom) return null;
    const shellBottom = this.shell(older).getBoundingClientRect().bottom;
    const lower = shellBottom < upper ? Math.max(shellBottom, earlier.bottom) : earlier.bottom;
    const top = root.scrollTop + (lower + upper) / 2 - (this.viewport(root).top + root.clientHeight / 2);
    return { root, older: olderId, newer: newerId, top };
  }
  private measuredJump(root: HTMLElement, id: string, direction: Direction): number | null {
    if (this.triedMeasuredJump || root !== this.geometryRoot || this.returnWitness?.id === id) return null;
    const anchorId = this.readingReference(id, root)?.anchor;
    const segment = this.store.segments.find(part => part.ordered && part.ids.includes(id));
    if (!anchorId || !segment?.ids.includes(anchorId)) return null;
    const anchor = this.nodes.get(anchorId);
    if (!anchor?.isConnected || !root.contains(anchor)) return null;
    const y = root.scrollTop + anchor.getBoundingClientRect().top - this.viewport(root).top;
    const top = this.geometry.estimate(id, [{ id: anchorId, y }], segment.ids, root.clientWidth);
    if (top === null || top < 0 || top > root.scrollHeight - root.clientHeight) return null;
    const distance = direction === 'older' ? root.scrollTop - top : top - root.scrollTop;
    return distance >= 2 * root.clientHeight ? top : null;
  }
  private messageAnchor(root: HTMLElement, id: string, window: MountedWindow): number | null {
    if (this.triedMessageAnchor) return null;
    const main = window[0]?.node.closest('main') ?? root.closest('main');
    if (!main) return null;
    // A virtualizer may already have positioned the row shell, but deferred
    // rendering its contents. Use its rectangle only to request a mount.
    const raw = this.historyId(id);
    if (raw) {
      const key = CSS.escape(raw);
      const rows = [...main.querySelectorAll<HTMLElement>(
        `[data-turn-key="${key}"],[data-chatgpt-search-message-ids~="${key}"]`)].filter(node =>
          root.contains(node) && !node.closest('aside,nav,form,[hidden],[inert],[aria-hidden="true"]') &&
          node.getBoundingClientRect().height > 0 && getComputedStyle(node).visibility === 'visible');
      if (rows.length && rows.every(row => rows[0].contains(row)))
        return clampScrollTop(root, root.scrollTop + rows[0].getBoundingClientRect().top - this.viewport(root).top);
    }
    const markers = [...main.querySelectorAll<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)].filter(node =>
      root.contains(node) && node.matches('[data-user-message-bubble], [data-message-author-role="user"], [data-conversation-role="user"], [data-turn="user"]') &&
      !node.closest('aside, nav, form, [hidden], [inert], [aria-hidden="true"], [data-turn="assistant"], [data-message-author-role="assistant"], [data-conversation-role="assistant"]') &&
      getComputedStyle(node).visibility === 'visible' && node.getBoundingClientRect().height > 0);
    if (markers.length !== 1) return null;
    const top = root.scrollTop + markers[0].getBoundingClientRect().top - this.viewport(root).top;
    return Math.max(0, Math.min(top, root.scrollHeight - root.clientHeight));
  }
  private historyId(id: string): string | null {
    const h = this.history;
    if (!h || h.epoch !== this.store.epoch || !this.store.ordered || !id.startsWith(h.prefix) ||
        !this.store.canSeek(id) || this.returnWitness?.id === id) return null;
    const raw = id.slice(h.prefix.length), rank = h.ranks.get(raw);
    return rank !== undefined && this.store.entries[rank]?.id === id ? raw : null;
  }
  private async queryLayout(target: string): Promise<TurnLayout | null> {
    const report = this.renderer;
    if (report.state !== 'ready' && report.state !== 'paging') return null;
    report.queries++;
    this.lastLayoutPage = report.pages;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const hint: TurnLayout | null = await Promise.race([
        browser.runtime.sendMessage({ kind: 'navigation:layout', context: this.store.context, target }),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 400); }),
      ]);
      report.state = !hint ? 'unavailable' : !hint.present ? 'paging' : hint.top === null ? 'range' : 'geometry';
      return hint;
    } catch { report.state = 'unavailable'; return null; }
    finally { clearTimeout(timer); }
  }

  private noteHead(root: HTMLElement, window: MountedWindow): void {
    const h = this.history;
    if (!h || root.scrollTop > 2) return;
    const row = window[0];
    const id = row?.ids.map(key => this.promptFor(key)).find(Boolean);
    if (!id || !this.historyId(id)) return;
    const top = row.node.getBoundingClientRect().top - this.viewport(root).top;
    if (top < -2 || top > root.clientHeight * .4) return;
    const rank = h.ranks.get(id.slice(h.prefix.length))!, extent = root.scrollHeight;
    const last = this.lastHead;
    if (last?.root === root && last.rank === rank && Math.abs(last.extent - extent) <= 2) return;
    const batch = last?.root === root && last.extent < extent - 2 && last.rank > rank ? last.rank - rank : undefined;
    this.lastHead = {root, extent, rank, batch};
    this.pageHead = this.lastHead;
  }
  private historyJump(root: HTMLElement, raw: string, window: MountedWindow, direction: Direction | null,
    layout: TurnLayout | null): Jump | null {
    const h = this.history!, target = h.ranks.get(raw)!;
    const extent = root.scrollHeight, height = root.clientHeight, viewport = this.viewport(root);
    const toward = (top: number) => direction === null || (direction === 'older' ? top < root.scrollTop : top > root.scrollTop);
    if (layout?.top != null && layout.top < extent && toward(layout.top) && !this.triedRow) {
      this.triedRow = true;
      return { method: 'renderer-row', top: clampScrollTop(root, layout.top) };
    }
    const points: { rank: number; top: number; bottom: number }[] = [];
    for (const { node, ids } of window) {
      const id = ids.map(key => this.promptFor(key)).find(Boolean);
      if (!id || !ids.some(key => this.mounted(key))) continue;
      const rank = h.ranks.get(id.slice(h.prefix.length));
      if (rank === undefined || h.ids[rank] !== id || this.store.entries[rank]?.id !== id) continue;
      const rect = node.getBoundingClientRect();
      const bottom = root.scrollTop + rect.bottom - viewport.top;
      // Some renderers place the answer in a separate sibling row.
      const previous = points.at(-1);
      if (previous?.rank === rank) previous.bottom = Math.max(previous.bottom, bottom);
      else points.push({ rank, top: root.scrollTop + rect.top - viewport.top, bottom });
    }
    const edge = points[0];
    if (!edge || !points.some(p => p.bottom > root.scrollTop && p.top < root.scrollTop + height) ||
        points.some((p,i) => i && (p.rank <= points[i-1].rank || p.top <= points[i-1].top))) return null;
    // Only positions within the currently loaded interval are meaningful.
    // Its first entry can be far past rank zero in the server directory.
    const first = layout?.first.map(id => h.ranks.get(id)).find(rank => rank !== undefined);
    if (first !== undefined && first <= edge.rank && (!layout?.present || first <= target)) {
      this.pageHead = {root, extent, rank:first};
    } else if (root.scrollTop <= 2) {
      this.noteHead(root, window);
    } else if (this.lastHead?.root === root && this.lastHead.batch && extent > this.lastHead.extent + 2 &&
        edge.rank === this.lastHead.rank && Math.abs(edge.top - (extent - this.lastHead.extent)) < height / 2) {
      // The same prompt moved down by exactly the newly inserted height.
      // Project only within that page, using the previous observed batch size.
      this.pageHead = {root, extent, rank:Math.max(0, edge.rank - this.lastHead.batch)};
    }
    const head = this.pageHead;
    const sameRange = head && head.root === root && Math.abs(head.extent - extent) <= 2;
    const origin = sameRange ? head.rank : undefined;
    const newerPage = head && head.root === root && extent > head.extent + 2 && target < head.rank;
    // Without renderer metadata only head for the boundary on strong evidence
    // of a short loaded suffix. Re-evaluate after each actual prepend.
    const pitch = points[1]?.rank === edge.rank+1 ? points[1].top - edge.top :
      points.length === 1 ? edge.bottom - edge.top : 0;
    const shortSuffix = origin === undefined && edge.rank - target >= 12 && pitch > 0 &&
      edge.top < .3 * edge.rank * Math.min(pitch, (extent-edge.top)/(h.ids.length-edge.rank));
    if (!layout?.present && direction !== 'newer' && target < edge.rank &&
        (target === 0 || (origin !== undefined && target < origin) || newerPage || shortSuffix) &&
        Math.abs(this.pagedExtent - extent) > 2 && this.rankProbe !== 'done') {
      this.pagedExtent = extent;
      this.renderer.pages++;
      return {method:'history-page',top:0};
    }
    return null;
  }
  private neighborJump(root: HTMLElement, target: string, window: MountedWindow, direction: Direction | null): number | null {
    if (this.triedNeighbor || this.rankProbe === 'done' || !direction) return null;
    const segment = this.store.segments.find(part => part.ordered && part.ids.includes(target));
    if (!segment) return null;
    const older = direction === 'older';
    const adjacent = segment.ids[segment.ids.indexOf(target) + (older ? 1 : -1)];
    const row = window.find(item => item.ids.includes(adjacent));
    if (!row || !this.mounted(adjacent)) return null;
    // Enter the adjacent turn from its near side. Never extrapolate over a
    // tiny prompt immediately following a multi-screen answer.
    const rect = row.node.getBoundingClientRect(), viewport = this.viewport(root);
    if (!older && !row.node.querySelector('[data-conversation-role="assistant"],[data-message-author-role="assistant"]')) return null;
    const edge = older ? rect.top - 24 : rect.bottom + 2;
    const top = clampScrollTop(root, root.scrollTop + edge - viewport.top);
    if (older ? top >= root.scrollTop - 2 : top <= root.scrollTop + 2) return null;
    this.triedNeighbor = true;
    return top;
  }
  private rankJump(root: HTMLElement, id: string, window: MountedWindow, knownDirection: Direction | null): number | null {
    if (this.triedMessageAnchor || this.rankProbe === 'done') return null;
    const segment = this.store.segments.find(part => part.ordered && part.ids.includes(id));
    if (!segment || segment.ids.length < 8) return null;
    const viewport = this.viewport(root);
    if (!window.some(item => {
      const rect = item.node.getBoundingClientRect();
      return rect.bottom > viewport.top && rect.top < viewport.bottom;
    })) return null;
    const { scrollHeight: extent, clientHeight: height, clientWidth: width } = root;
    const probe = this.rankProbe ?? { root, extent, width, height, samples: new Map<string, number>(), requests: [] };
    if (probe.root !== root || probe.width !== width || probe.height !== height) {
      this.rankProbe = 'done';
      return null;
    }
    // Remeasure after a virtual resize without resetting the retry budget.
    if (Math.abs(probe.extent - extent) > height / 4) {
      probe.samples.clear();
      probe.extent = extent;
    }
    this.rankProbe = probe;
    if (probe.requests.length >= 5) return null;
    const ranks = new Map(segment.ids.map((promptId, rank) => [promptId, rank]));
    const target = ranks.get(id)!;
    const currentRanks: number[] = [];
    for (const key of window.flatMap(item => item.ids)) {
      const promptId = this.promptFor(key), mounted = this.nodes.get(key);
      if (!promptId || !mounted || !this.mounted(key) || !root.contains(mounted)) continue;
      const rank = ranks.get(promptId);
      if (rank === undefined || currentRanks.includes(rank)) continue;
      // An answer alone supplies a coarse range hint, never a mounted prompt.
      const node = key === promptId ? mounted : this.shell(mounted);
      currentRanks.push(rank);
      probe.samples.set(promptId, root.scrollTop + node.getBoundingClientRect().top - viewport.top);
    }
    const head = this.pageHead;
    const calibrated = head && head.root === root && Math.abs(head.extent - extent) <= 2 &&
      head.rank <= target && segment.ids[head.rank] === this.history?.ids[head.rank] && this.historyId(id) !== null;
    const origin = calibrated ? head.rank : 0;
    if (!currentRanks.length || (!calibrated && !probe.requests.length && currentRanks.some(rank => Math.abs(target - rank) < 5))) return null;
    const samples = [...probe.samples].flatMap(([promptId, top]) => {
      const rank = ranks.get(promptId);
      return rank === undefined || rank < origin ? [] : [{ rank: rank - origin, top }];
    });
    const estimated = estimateRankTop(target - origin, segment.ids.length - origin, extent, samples);
    if (estimated === null) return null;
    // A global average can sail over several short replies near the target.
    // Limit the final approach to the spacing of live consecutive prompts.
    let approach = estimated;
    if (knownDirection && (calibrated || probe.requests.length)) {
      const sign = knownDirection === 'older' ? -1 : 1;
      const edgeRank = sign < 0 ? Math.min(...currentRanks) : Math.max(...currentRanks);
      const remaining = (target - edgeRank) * sign;
      if (remaining > 0 && remaining <= 4) {
        const edgeTop = probe.samples.get(segment.ids[edgeRank])!;
        const spans = [1, 2].flatMap(index => {
          const rank = edgeRank - sign * index;
          if (!currentRanks.includes(rank) || !currentRanks.includes(rank + sign)) return [];
          const spacing = (probe.samples.get(segment.ids[rank + sign])! - probe.samples.get(segment.ids[rank])!) * sign;
          return spacing > 0 ? [spacing] : [];
        });
        const limit = remaining * (spans.length ? Math.min(...spans) : height);
        if ((estimated - edgeTop) * sign > limit) approach = edgeTop + sign * limit;
      }
    }
    const top = Math.max(0, Math.min(approach, extent - height));
    const delta = top - root.scrollTop;
    // After a long jump, a near miss can be less than a screen away.
    // Correct it immediately instead of waiting for the edge nudge timer.
    const minMove = knownDirection && (calibrated || probe.requests.length) ? height / 4 : height;
    if (Math.abs(delta) < minMove || (knownDirection && (delta < 0 ? 'older' : 'newer') !== knownDirection) ||
      probe.requests.some(previous => Math.abs(previous - top) < Math.min(minMove, height / 2))) return null;
    probe.requests.push(top);
    return top;
  }
  private collectedRun(root: HTMLElement, window: MountedWindow): { top: number; id: string } | null {
    // Only bridge spans measured on this page with every adjacent pair seen
    // together. Restored directory order alone cannot establish coverage.
    if (!this.collection || this.triedMeasuredJump || !this.store.ordered || root !== this.geometryRoot) return null;
    const anchor = window.flatMap(row => row.ids).find(id => this.store.mounted.has(id) && this.mounted(id));
    if (!anchor) return null;
    const ids = this.store.entries.map(entry => entry.id);
    const end = ids.indexOf(anchor);
    let start = end;
    while (start > 0 && this.adjacent.get(ids[start - 1]) === ids[start] && this.store.canSeek(ids[start - 1])) start--;
    if (end - start < 6) return null;
    // Leave a two-prompt overlap before the unverified part of the directory.
    const id = ids[start + 2];
    const y = root.scrollTop + this.nodes.get(anchor)!.getBoundingClientRect().top - this.viewport(root).top;
    const top = this.geometry.estimate(id, [{ id: anchor, y }], ids, root.clientWidth);
    return top !== null && top >= 0 && root.scrollTop - top > 2 * root.clientHeight ? { top, id } : null;
  }
  private planJump(root: HTMLElement, target: string | null, window: MountedWindow, direction: Direction,
    hasGap: boolean, knownDirection: Direction | null, layout: TurnLayout | null): Jump | null {
    if (target === null || !this.store.canSeek(target) || this.returnWitness?.id === target) return null;
    const anchor = this.messageAnchor(root, target, window);
    if (anchor !== null) return { method: 'message-anchor', top: anchor };
    if (hasGap) return null;
    // Real pagination reflows answers and invalidates previously measured
    // spans. Prefer the current renderer's row over a sum of older heights.
    const raw = this.historyId(target);
    if (raw && layout?.top != null) {
      const plan = this.historyJump(root, raw, window, knownDirection, layout);
      if (plan) return plan;
    }
    const measured = this.measuredJump(root, target, direction);
    if (measured !== null) return { method: 'measured-jump', top: measured };
    if (raw && layout?.top == null) {
      const plan = this.historyJump(root, raw, window, knownDirection, layout);
      if (plan) return plan;
    }
    const neighbor = this.neighborJump(root, target, window, knownDirection);
    if (neighbor !== null) return { method: 'neighbor-edge', top: neighbor };
    const rank = this.rankJump(root, target, window, knownDirection);
    if (rank === null) return null;
    if (raw && this.pageHead?.root === root && Math.abs(this.pageHead.extent - root.scrollHeight) <= 2) {
      this.renderer.corrections++;
      return { method: 'history-range', top: rank };
    }
    return { method: 'rank-jump', top: rank };
  }
  private boundaryLoading(root: HTMLElement, viewport: { top: number; bottom: number }): boolean {
    // Hidden progress placeholders never describe pending visible history.
    // Root/main busy flags and visible loaders in the conversation do.
    const candidates = new Set<Element>([root, ...document.querySelectorAll('main[aria-busy="true"], main [aria-busy="true"], main [data-loading="true"], main [role="progressbar"], main [data-testid="loading-conversation"]')]);
    for (const node of candidates) {
      if (node === root && node.getAttribute('aria-busy') !== 'true' && node.getAttribute('data-loading') !== 'true') continue;
      if (node.closest('aside, nav, form, [aria-hidden="true"], [hidden], #chatgpt-toc-root')) continue;
      let visible = true;
      for (let parent: Element | null = node; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) { visible = false; break; }
      }
      const rect = node.getBoundingClientRect();
      if (visible && rect.width > 0 && rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom) return true;
    }
    return false;
  }
  async load(direction: Direction, signal: AbortSignal, timeout: number, targetId: string | null = null): Promise<boolean> {
    if (signal.aborted) return false;
    const epoch = this.store.epoch, context = location.origin + location.pathname;
    if (this.store.context !== context) throw new Error('Conversation changed');
    if (targetId === null && this.collection) direction = 'older';
    const raw = targetId && this.historyId(targetId);
    let layout: TurnLayout | null = null;
    if (raw && targetId) {
      // A busy page can exceed the 400ms query budget while prepending.
      // Probe again after progress, without blocking each scroll on a miss.
      if (this.renderer.state === 'unavailable' && this.renderer.pages >= this.lastLayoutPage + 2)
        this.renderer.state = 'ready';
      if (this.renderer.state === 'ready' || this.renderer.state === 'paging') layout = await this.queryLayout(raw);
      if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname) return false;
      // A second scroll event may have replaced every row during the query
      // without changing a single ID. Use one fresh snapshot for both maps.
      this.refresh(direction);
      if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname) return false;
      if (this.canLocate(targetId)) return true;
    }
    const root = this.scroller(this.nodes.values().next().value);
    const knownDirection = targetId === null ? null : this.directionHint(targetId, root);
    direction = knownDirection ?? direction;
    const window = this.frontier(root), edge = direction === 'older' ? window[0] : window.at(-1);
    const signature = (items: typeof window) => items.flatMap(item => item.ids).join('|');
    const beforeSignature = signature(window), before = new Set(this.store.entries.map(e => e.id));
    const beforeWindow = new Set(window.flatMap(item => item.ids));
    const beforeMounted = this.store.mounted;
    const candidateGap = targetId === null ? null : this.mountedGap(root, targetId);
    const gap = candidateGap && (!knownDirection || (candidateGap.top < root.scrollTop ? 'older' : 'newer') === knownDirection)
      ? candidateGap : null;
    const previousGap = this.lastGap;
    const resume = targetId === null ? this.collectedRun(root, window) : null;
    const jump: Jump | null = resume ? { method: 'measured-jump', top: resume.top }
      : this.planJump(root, targetId, window, direction, !!gap, knownDirection, layout);
    BATCH_ONLY: if (BATCH_PAGES && this.batchRequested && jump?.method === 'history-page' && this.history?.requestedTurns &&
        this.renderer.state !== 'off' && !this.renderer.batch) {
      const report = this.renderer;
      await requestPageBatch(context, this.history.requestedTurns, signal, state => { report.batch = state; });
      if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname ||
          !root.isConnected || targetId && this.mounted(targetId)) return false;
    }
    const gapJump = gap && (!previousGap || gap.root !== previousGap.root || gap.older !== previousGap.older ||
      gap.newer !== previousGap.newer || Math.abs(gap.top - previousGap.top) > 2);
    const phase: LoadReport['phase'] = jump !== null ? 'jump' : targetId === null && this.collection ? 'head' : 'scan';
    this.lastLoadReport = { phase, added: this.lastLoadReport.added, steps: this.lastLoadReport.steps + 1 };
    this.loadDirection = direction; this.loadSignal = signal;
    const attempt: Attempt = { method: jump?.method ?? (gap ? 'between-mounted-prompts' : edge ? 'mounted-edge-anchor' : 'wait-for-mounted-anchor'), before: root.scrollTop,
      requested: root.scrollTop, after: root.scrollTop, heightBefore: root.scrollHeight, heightAfter: root.scrollHeight, scrollEvents: 0, replaced: false };
    this.lastAttempt = attempt;
    const observeScroll = (event: Event) => {
      if (event.target === root || (event.target === document && root === document.scrollingElement)) attempt.scrollEvents++;
    };
    const collection = targetId === null ? this.collection : null;
    const main = edge?.node.closest('main') ?? document.querySelector('main');
    let wakeOnMount: (() => void) | undefined;
    // A mounted ID can remain unchanged while its answer streams, or while a
    // placeholder is replaced. These mutations defer boundary proof without
    // pretending that changed text or layout discovered another prompt.
    const renderObserver = main ? new MutationObserver(records => {
      if (signal.aborted) return;
      const relevant = records.filter(record => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        return target && !target.closest('aside, nav, form, [role="textbox"], [contenteditable="true"], #chatgpt-toc-root');
      });
      if (relevant.length && collection && this.collection === collection) {
        collection.lastRenderActivity = performance.now(); collection.boundary.reset();
      }
      if (relevant.some(record => record.type === 'childList' &&
        [...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element && (node.matches(mountSelector) || node.querySelector(mountSelector))))) wakeOnMount?.();
    }) : null;
    // Geometry handles style/class changes with the same 2px tolerance; counting
    // every cosmetic mutation as rendering would make small jitter stall proof.
    if (main) renderObserver?.observe(main, { subtree: true, childList: true,
      ...(collection ? { characterData: true, attributes: true, attributeFilter: ['aria-busy', 'data-loading'] } : {}) });
    // Only the active scroller's notifications matter. Progress still requires mounted rows.
    document.addEventListener('scroll', observeScroll, { capture: true, passive: true });
    try {
      const edgeRect = edge?.node.getBoundingClientRect(), startViewport = this.viewport(root);
      // Do not undo a previous batch's directional nudge by aligning a
      // now-trailing edge in the opposite direction.
      const movesTowardTarget = edgeRect && (direction === 'older'
        ? edgeRect.top < startViewport.top - 2 : edgeRect.bottom > startViewport.bottom + 2);
      if (jump !== null) {
        if (jump.method === 'measured-jump') this.triedMeasuredJump = true;
        if (jump.method === 'message-anchor') this.triedMessageAnchor = true;
        this.observe?.('plugin-' + jump.method, targetId ?? undefined);
        attempt.requested = jump.top;
        if (jump.method === 'history-page' && root.scrollTop <= 2 && !this.boundaryLoading(root, startViewport)) {
          // A renderer pinned at zero needs a new edge crossing. Keep this
          // within one prompt and only do it once for each new extent.
          this.scrollConversation(root, Math.min(48, root.clientHeight / 8));
          await new Promise<void>(resolve => scheduleNavigationCheck(resolve, 48));
          if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname ||
              !root.isConnected) return false;
        }
        this.scrollConversation(root, jump.top, true);
      } else if (gapJump) {
        this.lastGap = gap;
        this.observe?.('plugin-gap', targetId ?? undefined);
        attempt.requested = gap.top;
        this.scrollConversation(root, gap.top, true);
      } else {
        this.reportMotion?.('search', direction);
        if (!gap && movesTowardTarget && edge?.node.isConnected && !signal.aborted && (!collection?.anchor || collection.anchor.root !== root || collection.anchor.signature !== beforeSignature)) {
          this.observe?.('plugin-load-' + direction, edge.ids[0]);
          const delta = direction === 'older' ? edgeRect.top - startViewport.top : edgeRect.bottom - startViewport.bottom;
          attempt.requested = root.scrollTop + delta;
          this.scrollConversation(root, attempt.requested);
          if (collection) collection.anchor = { root, signature: beforeSignature };
        }
      }
      return await new Promise<boolean>(resolve => {
        const started = performance.now();
        let cancelPoll: (() => void) | undefined, pollDue = 0, nudged = false, finished = false, lastNudgeAt = 0;
        let changedSince = started, last = beforeSignature;
        const finish = (progress: boolean, outcome = progress ? 'advanced' : 'stalled') => {
          if (finished) return; finished = true; cancelPoll?.(); signal.removeEventListener('abort', aborted);
          if (this.lastAttempt === attempt) this.recordTiming(attempt.method, started, outcome);
          resolve(progress);
        };
        const aborted = () => finish(false, 'aborted');
        const poll = () => {
          if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname) { finish(false); return; }
          this.refresh(direction);
          if (signal.aborted || epoch !== this.store.epoch || context !== location.origin + location.pathname) { finish(false); return; }
          const currentRoot = this.scroller(this.nodes.values().next().value), current = this.frontier(currentRoot), currentSignature = signature(current);
          attempt.after = currentRoot.scrollTop; attempt.heightAfter = currentRoot.scrollHeight;
          attempt.replaced ||= currentRoot !== root || !root.isConnected;
          const added = this.store.entries.filter(e => e.stable && !before.has(e.id)).length;
          const now = performance.now(), elapsed = now - started;
          if (currentSignature !== last) { last = currentSignature; changedSince = performance.now(); }
          const boundary = direction === 'older' ? current[0] : current.at(-1);
          const viewport = this.viewport(currentRoot), rect = boundary?.node.getBoundingClientRect();
          const loading = collection ? this.boundaryLoading(currentRoot, viewport) : false;
          const physical = !!rect && (direction === 'older'
            ? currentRoot.scrollTop <= 2 && rect.top >= viewport.top - 2 && rect.top < viewport.bottom
            : currentRoot.scrollTop + currentRoot.clientHeight >= currentRoot.scrollHeight - 2 && rect.bottom <= viewport.bottom + 2 && rect.bottom > viewport.top);
          const boundaryStatus = collection?.boundary.observe({ now, physical, loading, hidden: document.hidden,
            rendering: now - collection.lastRenderActivity < 320, root: currentRoot, node: boundary?.node ?? null, signature: currentSignature,
            geometry: [currentRoot.scrollHeight, currentRoot.clientHeight, currentRoot.clientWidth, currentRoot.scrollTop,
              viewport.top, viewport.bottom, rect?.top ?? NaN, rect?.bottom ?? NaN] });
          if (boundaryStatus) attempt.boundary = { ...boundaryStatus, stableMs: Math.round(boundaryStatus.stableMs) };
          // A hidden page may have ignored the top crossing. Re-enter once
          // on reveal, only if the same loaded edge is still at the top.
          if (collection && physical && document.hidden) {
            collection.hiddenEdge = { root: currentRoot, signature: currentSignature };
          } else if (collection?.hiddenEdge) {
            const edge = collection.hiddenEdge;
            if (!physical || edge.root !== currentRoot || edge.signature !== currentSignature) {
              collection.hiddenEdge = undefined;
            } else if (!loading && !boundaryStatus?.rendering && currentRoot.scrollHeight > currentRoot.clientHeight + 2) {
              collection.hiddenEdge = undefined;
              collection.boundary.reset();
              collection.anchor = undefined;
              this.observe?.('plugin-reenter-head');
              this.scrollConversation(currentRoot, Math.min(96, currentRoot.clientHeight / 4));
              schedulePoll(80);
              return;
            }
          }
          if (resume) {
            if (!loading && current.some(row => row.ids.includes(resume.id)) && this.canLocate(resume.id)) {
              this.lastLoadReport.added += added;
              finish(true, 'resumed'); return;
            }
            // A stale height estimate or an edge-only renderer cannot prove
            // continuity. Rejoin the starting window and scan normally.
            if (elapsed >= Math.min(900, timeout - 200)) {
              if (root === currentRoot) this.scrollConversation(root, attempt.before);
              finish(false, 'resume-miss'); return;
            }
            schedulePoll(48); return;
          }
          if (targetId !== null && this.mounted(targetId)) { this.lastLoadReport.added += added; finish(true, 'mounted'); return; }
          if (jump?.method === 'history-page' && targetId && currentRoot === root && current.length) {
            this.noteHead(currentRoot, current);
            const offset = this.readingReference(targetId, root)?.offset;
            const expanded = currentRoot.scrollHeight > attempt.heightBefore + 2;
            // A prepend often preserves exactly the same IDs and viewport.
            // Don't mistake the first (old) window at zero for the new batch.
            if (expanded && (currentRoot.scrollTop > 2 || now - changedSince >= 220)) {
              this.rankProbe = null;
              finish(true, 'prepended'); return;
            }
            if (offset !== undefined && offset < 0 && elapsed < Math.min(this.renderer.batch === 'active' ? 3200 : 2000,timeout-200)) {
              schedulePoll(document.hidden ? 160 : 48);
              return;
            }
          }
          // An overlapping window with a new leading edge is enough to
          // continue walking after a second sample confirms the same IDs.
          const advanced = !!boundary && currentRoot === root &&
            boundary.ids.every(id => !beforeWindow.has(id)) && current.some(item => item.ids.some(id => beforeWindow.has(id)));
          // The collector can immediately consume an overlapping, newly
          // parsed prompt block. A spacer, pinned tail or loader is insufficient.
          if (collection && advanced && !loading && current.some(item => item.ids.some(id =>
            beforeMounted.has(id) && this.store.mounted.has(id))) &&
            current[0].ids.some(id => !beforeMounted.has(id) && this.store.mounted.has(id) && this.store.canSeek(id))) {
            this.lastLoadReport.added += added;
            finish(true, 'overlap'); return;
          }
          const quiet = now - changedSince;
          // The nearest window can switch to already-mounted pinned turns.
          // A probe only advances when the renderer supplies a new prompt.
          const newMount = jump !== null && [...this.store.mounted].some(id => !beforeMounted.has(id) && this.store.canSeek(id));
          // Two samples of a newly mounted, ordered viewport are sufficient
          // to refine the estimate. Keep the slower path for pinned rows.
          const reference = newMount && currentRoot === root && currentSignature !== beforeSignature &&
            targetId !== null ? this.readingReference(targetId, root) : null;
          const canRefine = reference && !beforeMounted.has(reference.anchor) &&
            this.store.mounted.has(reference.anchor) && current.some(item => item.ids.includes(reference.anchor));
          if (current.length && (jump === null || newMount) && (canRefine && quiet >= 16 ||
            advanced && quiet >= 50 || newMount && currentSignature !== beforeSignature && quiet >= 65 ||
            (added > 0 || currentSignature !== beforeSignature) && elapsed >= 320 && quiet >= 160)) {
            this.lastLoadReport.added += added;
            finish(true); return;
          }
          // Firefox can defer scroll delivery in hidden tabs until well after
          // our next nudge. Notify the scroller once if the actual move landed
          // but its listener has not received an event or rendered new rows.
          if (document.hidden && elapsed >= 20 && !attempt.scrollHint && attempt.scrollEvents === 0 && currentRoot === root &&
            root !== document.scrollingElement && root.isConnected && currentSignature === beforeSignature &&
            Math.abs(attempt.before - root.scrollTop) >= 1 && Math.abs(clampScrollTop(root, attempt.requested) - root.scrollTop) < 2) {
            attempt.scrollHint = true;
            root.dispatchEvent(new Event('scroll'));
            if (!finished) schedulePoll(16);
            return;
          }
          // A page can take longer than a row to appear. Never let a stalled
          // prepend disable rank correction for the rest of the navigation.
          if (jump?.method === 'history-page' && currentRoot === root && !newMount &&
              currentRoot.scrollTop <= 2 && elapsed >= 1800) {
            if (!this.retriedPage) {
              this.retriedPage = true;
              this.pagedExtent = -1;
            }
            finish(false, 'page-wait'); return;
          }
          // Some renderers only mount at the live edge. If a measured probe
          // leaves that same window in place, resume from the original anchor.
          const waitingForRows = jump && raw && !newMount && currentRoot === root &&
            Math.abs(root.scrollTop - attempt.before) >= root.clientHeight && !this.readingReference(targetId!, root);
          if (waitingForRows && elapsed < Math.min(2400, timeout - 200)) {
            schedulePoll(document.hidden ? 160 : 80); return;
          }
          if (jump !== null && jump.method !== 'history-page' && elapsed >= (document.hidden ? 1350 : 900) && currentRoot === root && !newMount &&
            root.scrollHeight === attempt.heightBefore &&
            Math.abs(root.scrollTop - clampScrollTop(root, attempt.requested)) < 2) {
            this.rankProbe = 'done';
            this.scrollConversation(root, attempt.before);
            finish(false, 'no-mount'); return;
          }
          // Continue through slow mounts. The configured collection wait
          // applies after the loaded boundary remains quiet.
          // The site's own deferred mount can take a full background timer tick.
          const waitForSite = document.hidden && Math.abs(currentRoot.scrollTop - attempt.before) >= 1;
          const nudgeDue = collection ? !physical && !loading && currentRoot.scrollTop > 2 &&
            elapsed - lastNudgeAt >= (waitForSite ? 1250 : !movesTowardTarget && !nudged ? 150 : 640)
            : !nudged && elapsed >= (waitForSite ? 1250 : knownDirection && !movesTowardTarget ? 120 : 640);
          if (jump === null && !gap && currentSignature === beforeSignature && boundary?.node.isConnected && rect && nudgeDue) {
            nudged = true; lastNudgeAt = elapsed;
            // Once anchored, continue from the current position; never re-align the
            // same shell between batches.
            const nearTarget = targetId !== null && (this.distanceTo(targetId) ?? Infinity) <= 2;
            const step = nearTarget ? Math.min(120, currentRoot.clientHeight * .2) : Math.max(80, currentRoot.clientHeight * .45);
            const top = direction === 'older' ? (physical ? -step : currentRoot.scrollTop - step)
              : currentRoot.scrollTop + Math.max(0, rect.bottom - viewport.bottom) + step;
            this.observe?.('plugin-nudge-' + direction);
            this.scrollConversation(currentRoot, top); attempt.requested = top;
          }
          if (collection && this.collectionWaitExpired) {
            this.lastLoadReport.added += added; finish(added > 0 || currentSignature !== beforeSignature); return;
          }
          if (elapsed >= Math.min(targetId === null ? 6500 : 1600, Math.max(0, timeout - 200)) && current.length) {
            this.lastLoadReport.added += added;
            finish(added > 0 || currentSignature !== beforeSignature); return;
          }
          if (elapsed >= Math.max(0, timeout - 200)) { finish(false); return; }
          schedulePoll(physical && collection ? 240 : canRefine ? 16 : advanced ? Math.max(16, 50 - quiet) :
            document.hidden && elapsed >= 200 ? 160 : 64);
        };
        function schedulePoll(delay: number): void {
          pollDue = performance.now() + delay;
          cancelPoll = scheduleNavigationCheck(poll, delay);
        }
        wakeOnMount = () => {
          if (finished || pollDue <= performance.now() + 16) return;
          cancelPoll?.();
          schedulePoll(16);
        };
        signal.addEventListener('abort', aborted, { once: true }); schedulePoll(document.hidden ? 24 : 64);
      });
    } finally {
      renderObserver?.disconnect();
      if (signal.aborted && collection) collection.boundary.reset();
      document.removeEventListener('scroll', observeScroll, { capture: true });
      if (this.loadSignal === signal) { this.loadSignal = null; this.loadDirection = null; }
    }
  }
  clearHighlight(): void { this.highlightCleanup?.(); }
  setReturnWitness(position: Position | null): void { this.returnWitness = position; }
  clearReturnWitness(): void { this.returnWitness = null; }
  dispose(): void { this.clearHighlight(); this.clearReturnWitness(); this.nodes.clear(); this.geometry.reset(); this.adjacent.clear(); this.answerPrompts.clear(); this.collection = null; }
}
