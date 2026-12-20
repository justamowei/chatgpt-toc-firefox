export async function textVersion(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// Serialized by Firefox into MAIN. Keep independent of extension state.
// Turn-list interface reference: https://gist.github.com/Fucose/fc9f1963666d75e7f93a5edceae137c7
export function jumpInPage(context: string, messageId: string, ticket: string): string {
  const current = () => location.origin + location.pathname === context &&
    document.getElementById('chatgpt-toc-root')?.dataset.jumpTicket === ticket;
  if (!current()) return 'failed';
  const conversation = location.pathname.split('/').filter(Boolean).at(-1);
  type Turn = { turnKey?: string; turn?: { messageIds?: string[] } };
  type Controller = {
    scrollToKey?: (key: string, pick: (row: Element) => Element, options: { align: string; signal: AbortSignal }) => unknown;
    scrollToMessage?: (id: string) => unknown;
  };
  type Fiber = {
    child?: Fiber; sibling?: Fiber;
    return?: Fiber; alternate?: Fiber; stateNode?: { current?: Fiber };
    ref?: { current?: Controller };
    memoizedProps?: { conversationId?: string; entries?: Turn[]; turnListApi?: Controller; ref?: Fiber['ref'] };
  };
  try {
    // React can retain the original host fiber after committing an alternate.
    // Resolve the active root even when the host itself has no alternate.
    const roots = new Set<Fiber>();
    const hosts = new Set<Element>([document.documentElement, document.body]);
    for (const main of document.querySelectorAll('main')) {
      if (main.closest('[hidden],[inert],[aria-hidden=true]') || !main.getClientRects().length) continue;
      for (let parent: Element | null = main; parent; parent = parent.parentElement) hosts.add(parent);
      for (const node of main.querySelectorAll('[data-turn-key],[data-message-id],[data-user-message-bubble],[data-conversation-role]')) {
        if (hosts.size >= 256) break;
        if (!node.closest('aside,nav,form,[hidden],[inert],[aria-hidden=true]')) hosts.add(node);
      }
    }
    let attached = false;
    for (const node of hosts) {
      for (const prop of Object.getOwnPropertyNames(node)) {
        if (!/^__react(?:Fiber|Container|InternalInstance)\$/.test(prop)) continue;
        let root = (node as unknown as Record<string, Fiber>)[prop];
        if (!root) continue;
        attached = true;
        for (let depth = 0; root.return && depth < 256; depth++) root = root.return;
        if (root.return) continue;
        const active = root.stateNode?.current;
        if (active && active !== root && active !== root.alternate) continue;
        roots.add(active ?? root);
      }
    }
    if (!roots.size) return attached ? 'no-current-root' : 'no-fiber';
    const keys = new Map<Controller, string>();
    const refs = new Set<Controller>();
    const direct = new Set<Controller>();
    const seen = new Set<Fiber>();
    const pending = [...roots];
    let stage = 0, inspectedEntries = 0;
    while (pending.length) {
      const f = pending.pop()!;
      if (seen.has(f)) continue;
      if (seen.size >= 50000) return 'scan-limit';
      seen.add(f);
      if (f.sibling) pending.push(f.sibling);
      if (f.stateNode instanceof Element && f.stateNode.matches('aside,nav,form,[hidden],[inert],[aria-hidden=true]')) continue;
      if (f.child) pending.push(f.child);
      const p = f.memoizedProps;
      if (!p || p.conversationId !== conversation) continue;
      stage = Math.max(stage, 1);
      if (!Array.isArray(p.entries)) continue;
      stage = Math.max(stage, 2);
      const api = p.turnListApi;
      const handles = [f.ref?.current, p.ref?.current, api].filter((v): v is Controller =>
        typeof v?.scrollToMessage === 'function');
      if (typeof api?.scrollToKey !== 'function' && !handles.length) continue;
      // An ID-aware handle can resolve a turn outside the loaded page.
      // Keep this fallback separate from confirmed list matches.
      for (const handle of handles) direct.add(handle);
      stage = 3;
      inspectedEntries += p.entries.length;
      if (inspectedEntries > 100000) return 'scan-limit';
      const matches = p.entries.filter(e => Array.isArray(e?.turn?.messageIds) && e.turn.messageIds.includes(messageId));
      if (!matches.length) continue;
      if (matches.length !== 1) return 'ambiguous';
      const key = matches[0].turnKey;
      if (typeof api?.scrollToKey === 'function' && typeof key === 'string' && key) {
        if (keys.has(api) && keys.get(api) !== key) return 'ambiguous';
        keys.set(api, key);
      }
      for (const handle of handles) refs.add(handle);
    }
    if (!current()) return 'failed';
    if (keys.size > 1 || (!keys.size && refs.size > 1)) return 'ambiguous';
    const byId = !keys.size && !refs.size && direct.size > 0;
    if (byId && direct.size !== 1) return 'ambiguous';
    if (!byId && !keys.size && !refs.size) return ['no-conversation', 'no-entries', 'no-controller', 'missing'][stage];
    const controller = new AbortController();
    const stop = () => controller.abort();
    document.addEventListener('toc-stop-' + ticket, stop, { once: true, signal: controller.signal });
    setTimeout(stop, 1500);
    if (keys.size) {
      const [api, key] = [...keys][0];
      const result = api.scrollToKey!(key, row => current() && !controller.signal.aborted
        ? row.querySelector('[data-chatgpt-search-message-ids~="' + CSS.escape(messageId) + '"]') ?? row : row,
        { align: 'top', signal: controller.signal });
      Promise.resolve(result).catch(stop);
      return 'key';
    }
    const handle = [...(byId ? direct : refs)][0];
    Promise.resolve(handle.scrollToMessage!(messageId)).catch(stop);
    return byId ? 'direct' : 'message';
  } catch { return 'failed'; }
}
