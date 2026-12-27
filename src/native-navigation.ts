export async function textVersion(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export interface TurnLayout { first: string[]; present: boolean; top: number | null; }

// Firefox serializes this function into the page. No extension state, network,
// or scroll writes here. Treat page-provided dimensions as disposable hints.
// Turn-list field reference: https://gist.github.com/Fucose/fc9f1963666d75e7f93a5edceae137c7
export function readTurnLayout(context: string, target: string): TurnLayout | null {
  type Entry = { turnKey?: string; turn?: { messageIds?: string[] } };
  type Props = { conversationId?: string; entries?: Entry[];
    turnListApi?: { getEntryGeometry?: (key: string) => { startPx?: number } | undefined } };
  type Fiber = { child?: Fiber; sibling?: Fiber; return?: Fiber; alternate?: Fiber;
    memoizedProps?: Props; stateNode?: { current?: Fiber } };
  if (location.origin + location.pathname !== context) return null;
  const conversation = location.pathname.split('/').filter(Boolean).at(-1);
  if (!conversation) return null;
  try {
    const mains = [...document.querySelectorAll('main')].filter(main =>
      !main.closest('[hidden],[inert],[aria-hidden=true]') && main.getClientRects().length);
    if (mains.length !== 1) return null;
    // A committed alternate can replace the root attached to a DOM node.
    const roots = new Set<Fiber>();
    const anchor = mains[0].querySelector('[data-turn-key],[data-message-id],[data-user-message-bubble]') ?? mains[0];
    for (let node: Element | null = anchor; node; node = node.parentElement) {
      for (const name of Object.getOwnPropertyNames(node)) {
        if (!/^__react(?:Fiber|Container|InternalInstance)\$/.test(name)) continue;
        let fiber = (node as unknown as Record<string, Fiber>)[name];
        for (let depth = 0; fiber?.return && depth < 256; depth++) fiber = fiber.return;
        const root = fiber?.stateNode?.current;
        if (root && !fiber.return && (root === fiber || root === fiber.alternate)) roots.add(root);
      }
    }
    const stack = [...roots], seen = new Set<Fiber>();
    let list: Props | undefined;
    while (stack.length) {
      const fiber = stack.pop()!;
      if (seen.has(fiber)) continue;
      if (seen.size >= 50000) return null;
      seen.add(fiber);
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.stateNode instanceof Element && fiber.stateNode.matches('nav,aside,form,[hidden],[inert],[aria-hidden=true]')) continue;
      if (fiber.child) stack.push(fiber.child);
      const props = fiber.memoizedProps;
      if (props?.conversationId !== conversation || !Array.isArray(props.entries) ||
          !props.entries.length || props.entries.length > 10000) continue;
      if (!props.entries.slice(0, 8).some(e => typeof e?.turnKey === 'string' || Array.isArray(e?.turn?.messageIds))) continue;
      if (list && list.entries !== props.entries) return null;
      if (!list || props.turnListApi?.getEntryGeometry) list = props;
    }
    if (!list?.entries) return null;
    let match: Entry | undefined;
    const first: string[] = [];
    for (const row of list.entries) {
      const ids = row?.turn?.messageIds;
      if (Array.isArray(ids) && ids.length > 1024) return null;
      if (first.length < 16) {
        if (typeof row?.turnKey === 'string') first.push(row.turnKey);
        if (Array.isArray(ids)) first.push(...ids.slice(0, 16));
      }
      if (row?.turnKey !== target && !(Array.isArray(ids) && ids.includes(target))) continue;
      if (match) return null;
      match = row;
    }
    const start = match?.turnKey && list.turnListApi?.getEntryGeometry?.(match.turnKey)?.startPx;
    return { first: first.slice(0, 16), present: !!match, top: typeof start === 'number' ? start : null };
  } catch { return null; }
}
