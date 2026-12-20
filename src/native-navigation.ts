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
    return?: Fiber; alternate?: Fiber; stateNode?: { current?: Fiber };
    ref?: { current?: Controller };
    memoizedProps?: { conversationId?: string; entries?: Turn[]; turnListApi?: Controller; ref?: Fiber['ref'] };
  };
  try {
    // Follow only the active ancestry of visible chat elements. Ignore stale
    // alternates, unrelated roots, hidden conversations and duplicate keys.
    const seen = new Set<Fiber>();
    const keys = new Map<Controller, string>();
    const refs = new Set<Controller>();
    let found = false;
    const nodes = document.querySelectorAll('main [data-turn-key], main [data-message-id], main [data-user-message-bubble], main [data-conversation-role]');
    for (const node of nodes) {
      if (seen.size > 1200) return 'unavailable';
      if (!node.getClientRects().length || node.closest('aside,nav,form,[hidden],[inert],[aria-hidden=true]')) continue;
      const prop = Object.getOwnPropertyNames(node).find(name => name.startsWith('__reactFiber$'));
      if (!prop) continue;
      let fiber = (node as unknown as Record<string,Fiber>)[prop];
      let root = fiber;
      for (let i = 0; root.return && i < 160; i++) root = root.return;
      if (root.return) continue;
      if (root.stateNode?.current && root.stateNode.current !== root) {
        if (!fiber.alternate || root.alternate !== root.stateNode.current) continue;
        fiber = fiber.alternate;
      }
      for (let f: Fiber | undefined = fiber; f && !seen.has(f) && seen.size < 1200; f = f.return) {
        seen.add(f);
        const p = f.memoizedProps;
        if (!p || p.conversationId !== conversation || !Array.isArray(p.entries)) continue;
        const api = p.turnListApi;
        const ref = f.ref?.current ?? p.ref?.current;
        if (typeof api?.scrollToKey !== 'function' && typeof ref?.scrollToMessage !== 'function') continue;
        found = true;
        const matches = p.entries.filter(e => Array.isArray(e?.turn?.messageIds) && e.turn.messageIds.includes(messageId));
        if (!matches.length) continue;
        if (matches.length !== 1) return 'ambiguous';
        const key = matches[0].turnKey;
        if (typeof api?.scrollToKey === 'function' && typeof key === 'string' && key) {
          if (keys.has(api) && keys.get(api) !== key) return 'ambiguous';
          keys.set(api, key);
        }
        if (typeof ref?.scrollToMessage === 'function') refs.add(ref);
      }
    }
    if (!current()) return 'failed';
    if (keys.size > 1 || (!keys.size && refs.size > 1)) return 'ambiguous';
    if (!keys.size && !refs.size) return found ? 'missing' : 'unavailable';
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
    Promise.resolve([...refs][0].scrollToMessage!(messageId)).catch(stop);
    return 'message';
  } catch { return 'failed'; }
}
