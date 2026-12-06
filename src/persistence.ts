import { CACHE_LIMITS, cleanStoredIndex, IndexStore, validStoredIndex, type Snapshot, type StoredGeneration, type StoredIndex } from './core';

export const CACHE_KEY = 'toc-index-v1';
const CACHE_TAILS_KEY = 'toc-index-v1-tails';
export const PROFILE_LIMITS = { characters: 6_000_000 };
export interface IndexBackend { load(context: string): Promise<unknown>; save(state: StoredIndex): Promise<void>; clearPage?(context: string): Promise<void>; }
export type PersistenceStatus = 'loading' | 'pending' | 'saved' | 'error' | 'off';
interface LocalStorage {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}
interface RecordCache { touched: number; state: StoredIndex; }
interface ProfileCache { version: 1; records: RecordCache[]; }
export function conversationContext(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== 'https://chatgpt.com' && !(parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1')) return null;
    if (!/^\/(?:g\/[^/]+\/)?c\/[A-Za-z0-9_-]+\/?$/.test(parsed.pathname)) return null;
    return parsed.origin + parsed.pathname;
  } catch { return null; }
}
function validProfile(value: unknown): value is ProfileCache {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const profile = value as ProfileCache;
  if (Object.keys(profile).length !== 2 || profile.version !== 1 || !Array.isArray(profile.records)) return false;
  const contexts = new Set<string>();
  for (const record of profile.records) {
    if (!record || typeof record !== 'object' || Array.isArray(record) || Object.keys(record).length !== 2 ||
      !Number.isSafeInteger(record.touched) || record.touched < 0 || !validStoredIndex(record.state) ||
      conversationContext(record.state.context) !== record.state.context || contexts.has(record.state.context)) return false;
    contexts.add(record.state.context);
  }
  return JSON.stringify(profile).length <= PROFILE_LIMITS.characters;
}
const fingerprint = (state: StoredIndex): string => JSON.stringify(state);

// Preserve other tabs' stable witnesses and cached seek hints. Unknown branches
// remain candidates; contradictory bodies, order or known branches are isolated.
export function mergeStoredIndices(previous: StoredIndex, incoming: StoredIndex): StoredIndex {
  if (!validStoredIndex(previous) || !validStoredIndex(incoming) || previous.context !== incoming.context) return structuredClone(incoming);
  const retiredIds = [...new Set([...(previous.retiredIds ?? []), ...(incoming.retiredIds ?? [])])].slice(-CACHE_LIMITS.entries);
  if (retiredIds.length) {
    previous = { ...previous, retiredIds };
    incoming = { ...incoming, retiredIds };
  }
  previous = cleanStoredIndex(previous);
  incoming = cleanStoredIndex(incoming);
  let active = structuredClone(incoming);
  const knownBranchChanged = previous.branch !== null && incoming.branch !== null && previous.branch !== incoming.branch;
  const generations: StoredGeneration[] = [...incoming.quarantine, ...previous.quarantine.map(generation =>
    knownBranchChanged && generation.reason === 'restored-unverified' ? { ...generation, reason: 'branch-change' as const } : generation)];
  if (previous.branch === null || incoming.branch === null || previous.branch === incoming.branch) {
    const store = new IndexStore();
    store.restoreState(previous, { context: incoming.context, branch: incoming.branch, entries: [] });
    const normalized = new IndexStore();
    normalized.restoreState(incoming, { context: incoming.context, branch: incoming.branch, entries: [] });
    const next = normalized.exportState();
    const observe = (state: StoredIndex) => {
      const entries = new Map(state.entries.map(entry => [entry.id, entry]));
      for (const segment of state.segments) {
        const items = segment.ids.map(id => entries.get(id)!);
        const head = state.observedHeadId, tail = state.observedTailId;
        if (segment.ordered) store.merge({ context: state.context, branch: state.branch, entries: items,
          observedHeadId: head && segment.ids.includes(head) ? head : undefined,
          observedTailId: tail && segment.ids.includes(tail) ? tail : undefined });
        else for (const entry of items) store.merge({ context: state.context, branch: state.branch, entries: [entry],
          observedHeadId: head === entry.id ? head : undefined, observedTailId: tail === entry.id ? tail : undefined });
      }
    };
    observe(next);
    const incomingIds = new Set(incoming.entries.map(entry => entry.id));
    for (const id of next.recovery?.candidateIds ?? [])
      if ((!incomingIds.has(id) || incoming.recovery?.candidateIds.includes(id)) && store.canSeek(id)) store.recoveredIds.add(id);
    active = store.exportState();
    active.context = incoming.context; active.branch = incoming.branch;
    generations.unshift(...active.quarantine); active.quarantine = [];
  } else if (previous.entries.length) generations.push({ reason: 'branch-change', entries: previous.entries,
    segments: previous.segments, ordered: previous.segments.length <= 1 && previous.segments.every(segment => segment.ordered) });
  // Allocate retention to already stored witnesses first. Hitting a bound must
  // stop new collection, rather than silently replace another tab's history.
  const allowed = new Map<string, Set<string>>(); let retained = 0, retainedCharacters = 0;
  const consider = (entry: StoredIndex['entries'][number]) => {
    const texts = allowed.get(entry.id) ?? new Set<string>(); allowed.set(entry.id, texts);
    if (texts.has(entry.text)) return;
    if (retained >= CACHE_LIMITS.entries || retainedCharacters + entry.text.length > CACHE_LIMITS.characters) {
      active.limitReason ??= retained >= CACHE_LIMITS.entries ? 'entries' : 'characters'; return;
    }
    texts.add(entry.text); retained++; retainedCharacters += entry.text.length;
  };
  const activeById = new Map(active.entries.map(entry => [entry.id, entry]));
  const keepArchived = (group: StoredGeneration, id: string): boolean =>
    knownBranchChanged || group.reason !== 'text-change' || !activeById.has(id);
  const historical = (groups: StoredGeneration[]) =>
    groups.flatMap(group => group.entries.filter(entry => keepArchived(group, entry.id)));
  // Reserving space for a replaced body and its replacement would count the
  // same live message twice. Preserve previous IDs first, at current lengths.
  for (const entry of [...previous.entries.map(entry => knownBranchChanged ? entry : activeById.get(entry.id) ?? entry),
    ...historical(previous.quarantine), ...active.entries, ...historical(generations)]) consider(entry);
  active.entries = active.entries.filter(entry => allowed.get(entry.id)?.has(entry.text));
  const activeIds = new Set(active.entries.map(entry => entry.id));
  if (active.observedHeadId && !activeIds.has(active.observedHeadId)) delete active.observedHeadId;
  if (active.observedTailId && !activeIds.has(active.observedTailId)) delete active.observedTailId;
  if (active.recovery) {
    active.recovery.candidateIds = active.recovery.candidateIds.filter(id => activeIds.has(id));
    if (!active.recovery.candidateIds.length) delete active.recovery;
  }
  active.segments = active.segments.map(segment => ({ ids: segment.ids.filter(id => activeIds.has(id)), ordered: segment.ordered })).filter(segment => segment.ids.length);
  let count = active.entries.length, characters = active.entries.reduce((total, entry) => total + entry.text.length, 0);
  const seen = new Map<string, Set<string>>();
  for (const entry of active.entries) { const texts = seen.get(entry.id) ?? new Set(); texts.add(entry.text); seen.set(entry.id, texts); }
  active.quarantine = [];
  for (const generation of generations) {
    const entries = generation.entries.filter(entry => {
      if (!keepArchived(generation, entry.id) || !allowed.get(entry.id)?.has(entry.text)) return false;
      const texts = seen.get(entry.id) ?? new Set<string>(); seen.set(entry.id, texts);
      if (texts.has(entry.text)) return false;
      if (count >= CACHE_LIMITS.entries || characters + entry.text.length > CACHE_LIMITS.characters) {
        active.limitReason ??= count >= CACHE_LIMITS.entries ? 'entries' : 'characters'; return false;
      }
      texts.add(entry.text); count++; characters += entry.text.length; return true;
    });
    if (!entries.length) continue;
    const ids = new Set(entries.map(entry => entry.id));
    active.quarantine.push({ reason: generation.reason, entries: structuredClone(entries), ordered: generation.ordered,
      segments: generation.segments.map(segment => ({ ids: segment.ids.filter(id => ids.has(id)), ordered: segment.ordered })).filter(segment => segment.ids.length) });
  }
  return active;
}

// The single background instance owns this queue, including loads, writes,
// pruning and clear. Content pages never overwrite a shared profile directly.
export class CacheBroker implements IndexBackend {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private storage: LocalStorage, private now: () => number = Date.now) {}
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const task = this.queue.then(work); this.queue = task.catch(() => {}); return task;
  }
  private async profile(): Promise<ProfileCache> {
    const values = await this.storage.get([CACHE_KEY, CACHE_TAILS_KEY]);
    const stored = values[CACHE_KEY];
    if (!validProfile(stored)) return { version: 1, records: [] };
    const profile = structuredClone(stored);
    const tails = values[CACHE_TAILS_KEY] as Record<string, { touched: number; id: string }> | undefined;
    for (const { state, touched } of profile.records) {
      const tail = tails?.[state.context];
      if (tail?.touched === touched && tail.id && state.entries.at(-1)?.id === tail.id) state.observedTailId = tail.id;
    }
    return profile;
  }
  private writeProfile(profile: ProfileCache): Promise<void> {
    // Older revisions strictly validate the original cache shape.
    const tails: Record<string, { touched: number; id: string }> = {};
    const records = profile.records.map(({ state, touched }) => {
      const { observedTailId, ...legacyState } = state;
      if (observedTailId) tails[state.context] = { touched, id: observedTailId };
      return { state: legacyState, touched };
    });
    return this.storage.set({ [CACHE_KEY]: { ...profile, records }, [CACHE_TAILS_KEY]: tails });
  }
  load(context: string): Promise<unknown> {
    return this.serial(async () => {
      if (conversationContext(context) !== context) return undefined;
      const profile = await this.profile(), record = profile.records.find(record => record.state.context === context);
      if (!record) return undefined;
      record.state = cleanStoredIndex(record.state);
      record.touched = Math.max(0, Math.floor(this.now()));
      await this.writeProfile(profile);
      return structuredClone(record.state);
    });
  }
  save(state: StoredIndex): Promise<void> {
    // Clone before joining the queue so subsequent caller mutation cannot alter a queued write.
    if (!validStoredIndex(state) || conversationContext(state.context) !== state.context) return Promise.reject(new Error('Invalid conversation cache'));
    const next = cleanStoredIndex(structuredClone(state));
    return this.serial(async () => {
      const profile = await this.profile(), previous = profile.records.find(record => record.state.context === next.context);
      const merged = previous ? mergeStoredIndices(previous.state, next) : next;
      if (previous && fingerprint(previous.state) === fingerprint(merged)) return;
      const bounded: ProfileCache = { version: 1, records: [{ touched: Math.max(0, Math.floor(this.now())), state: merged }] };
      let characters = JSON.stringify(bounded).length;
      if (characters > PROFILE_LIMITS.characters) throw new Error('Conversation cache exceeds serialized profile budget');
      const older = profile.records.filter(record => record.state.context !== next.context).sort((a, b) => b.touched - a.touched);
      for (const record of older) {
        characters += JSON.stringify(record).length + 1; // Include the array delimiter.
        if (characters > PROFILE_LIMITS.characters) break;
        bounded.records.push(record);
      }
      await this.writeProfile(bounded);
    });
  }
  clearPage(context: string): Promise<void> {
    if (conversationContext(context) !== context) return Promise.reject(new Error('Invalid conversation cache'));
    return this.serial(async () => {
      const profile = await this.profile();
      const records = profile.records.filter(record => record.state.context !== context);
      if (records.length !== profile.records.length) await this.writeProfile({ version: 1, records });
    });
  }
  clear(): Promise<void> { return this.serial(() => this.storage.remove([CACHE_KEY, CACHE_TAILS_KEY])); }
}

export function runtimeIndexBackend(send: (message: unknown) => Promise<unknown> = message => browser.runtime.sendMessage(message)): IndexBackend {
  return { load: context => send({ kind: 'cache:get', context }), save: async state => {
    const result = await send({ kind: 'cache:set', state });
    if (result !== true) throw new Error('Cache write rejected');
  }, clearPage: async context => {
    if (await send({ kind: 'cache:clear-page', context }) !== true) throw new Error('Cache clear rejected');
  } };
}

export class PersistentIndex {
  private context = '';
  private generation = 0;
  private writeGeneration = 0;
  private lastState = '';
  private savedState = '';
  private scheduledRevision = -1;
  private loading = false;
  private pendingSchedule = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  private clearingContext: string | null = null;
  private currentStatus: PersistenceStatus = 'off';
  get status(): PersistenceStatus { return this.currentStatus; }
  private setStatus(status: PersistenceStatus): void {
    if (this.currentStatus === status) return;
    this.currentStatus = status; this.options.onStatus?.(status);
  }
  constructor(private backend: IndexBackend, private store: IndexStore,
    private options: { incognito?: boolean; debounceMs?: number; onStatus?: (status: PersistenceStatus) => void } = {}) {}
  async restore(context: string, current: () => Snapshot): Promise<boolean> {
    const generation = ++this.generation, writeGeneration = this.writeGeneration, revision = this.store.cacheRevision;
    this.context = context; this.lastState = ''; this.savedState = ''; this.scheduledRevision = -1;
    if (this.closed || this.options.incognito || conversationContext(context) !== context) { this.setStatus('off'); return false; }
    this.loading = true;
    this.setStatus('loading');
    clearTimeout(this.timer); this.timer = undefined;
    try {
      const loaded = await this.backend.load(context);
      if (this.closed || generation !== this.generation || writeGeneration !== this.writeGeneration) return false;
      if (!validStoredIndex(loaded)) { this.setStatus('pending'); return false; }
      const snapshot = current();
      if (snapshot.context !== context || this.store.context !== context) return false;
      const state = this.store.cacheRevision === revision ? loaded : mergeStoredIndices(loaded, this.store.exportState());
      const restored = this.store.restoreState(state, snapshot);
      this.lastState = restored ? fingerprint(loaded) : '';
      this.savedState = this.lastState;
      this.setStatus(restored && fingerprint(this.store.exportState()) === this.savedState ? 'saved' : 'pending');
      return restored;
    } catch (error) {
      if (!this.closed && generation === this.generation) this.setStatus('error');
      throw error;
    } finally {
      if (generation === this.generation) {
        this.loading = false;
        if (this.pendingSchedule) { this.pendingSchedule = false; this.scheduledRevision = -1; this.schedule(); }
      }
    }
  }
  schedule(context = this.store.context): void {
    if (this.clearingContext === context) return;
    if (this.closed || this.options.incognito || conversationContext(context) !== context || this.store.context !== context) { this.setStatus('off'); return; }
    // Flush the old route before its store is reset; callers should invoke
    // flush before route reset. Scheduling never captures unrelated routes.
    if (this.context !== context) { this.generation++; this.context = context; this.lastState = ''; this.savedState = ''; this.loading = false; this.scheduledRevision = -1; }
    if (this.scheduledRevision === this.store.cacheRevision) return;
    this.scheduledRevision = this.store.cacheRevision;
    if (this.loading) { this.pendingSchedule = true; return; }
    // Continuous scroll must still reach storage; export/stringify at most
    // once per interval, rather than once per DOM or scroll observation.
    if (this.timer !== undefined) return;
    this.setStatus('pending');
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush().catch(() => {}); }, this.options.debounceMs ?? 400);
  }
  flush(): Promise<void> {
    if (this.clearingContext === this.store.context) return this.queue;
    clearTimeout(this.timer); this.timer = undefined; this.writeGeneration++;
    if (this.closed || this.options.incognito || conversationContext(this.store.context) !== this.store.context) { this.setStatus('off'); return this.queue; }
    const state = this.store.exportState(), key = fingerprint(state);
    if (!validStoredIndex(state)) { this.setStatus('error'); return this.queue; }
    if (key === this.lastState) { if (key === this.savedState) this.setStatus('saved'); return this.queue; }
    this.lastState = key;
    const generation = this.generation, revision = this.store.cacheRevision;
    this.setStatus('pending');
    const task = this.queue.then(() => this.backend.save(state)).then(() => {
      this.savedState = key;
      if (!this.closed && generation === this.generation && state.context === this.store.context)
        this.setStatus(revision === this.store.cacheRevision ? 'saved' : 'pending');
    });
    this.queue = task.catch(() => {
      if (this.lastState === key) this.lastState = '';
      if (!this.closed && generation === this.generation && state.context === this.store.context) this.setStatus('error');
    });
    return task;
  }
  async clearPage(context: string): Promise<void> {
    if (this.closed || this.clearingContext !== null || this.store.context !== context ||
      conversationContext(context) !== context || !this.backend.clearPage) throw new Error('Cannot clear this page');
    this.clearingContext = context;
    this.generation++; this.writeGeneration++;
    this.loading = false; this.pendingSchedule = false; this.scheduledRevision = -1;
    clearTimeout(this.timer); this.timer = undefined;
    try {
      // Older writes in this tab must finish before the serialized deletion;
      // no new writes may start for this context until deletion completes.
      await this.queue;
      await this.backend.clearPage(context);
      if (this.context === context) { this.lastState = ''; this.savedState = ''; }
    } finally { this.clearingContext = null; }
  }
  dispose(): void { clearTimeout(this.timer); this.closed = true; this.generation++; this.setStatus('off'); }
}
