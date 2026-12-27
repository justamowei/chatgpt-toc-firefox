import { isSpeakerLabel } from './core';
// Explicit role markers only: never infer a speaker from text or turn order.
const shellSelector = '[data-testid^="conversation-turn-"], [data-turn-id][data-turn]';
const selector = '[data-message-author-role], [data-conversation-role], [data-user-message-bubble], [data-chatgpt-agent-turn-start], [data-testid^="conversation-turn-"][data-turn], [data-turn-id][data-turn]';
const speakerLabelSelector = 'h1,h2,h3,h4,h5,h6,[role="heading"],.sr-only,.visually-hidden,[data-testid="user-message-label"]';
const mediaSelector = 'img, video, audio';
function speakerLabel(node: Element): boolean {
  return isSpeakerLabel(node.textContent ?? '') &&
    (node.matches(speakerLabelSelector) || !node.querySelector(mediaSelector));
}
const bubbleSelector = '[data-user-message-bubble]';
const excluded = 'aside, nav, form, [hidden], [inert], [aria-hidden="true"], [role="textbox"], [contenteditable="true"], #chatgpt-toc-root';
const assistantContainer = '[data-message-author-role="assistant"], [data-conversation-role="assistant"], [data-turn="assistant"]';
const userMarker = '[data-user-message-bubble], [data-message-author-role="user"], [data-conversation-role="user"], [data-turn="user"]';
type Role = 'user' | 'assistant';
export interface Turn { node: HTMLElement; role: Role; stableId: string | null; slot: string | null; text: string; }
function identity(node: Element | null, attribute: string): string | null { return node?.getAttribute(attribute)?.trim() || null; }
function textOf(node: HTMLElement, user = false, firstTextOnly = false): string {
  const parts: string[] = [];
  function read(current: Node): void {
    if (current.nodeType === 1 && (current as Element).matches('button, [role="button"], nav, script, style, svg, [aria-hidden="true"], [contenteditable="true"]')) return;
    // The site can render a leading screen-reader speaker label inside the turn.
    // Match its own element, never strip a prefix from the user's typed text.
    if (user && current !== node && current.nodeType === 1 &&
      !parts.some(part => part.trim()) && speakerLabel(current as Element) &&
      (current as Element).matches(speakerLabelSelector + ',[data-conversation-role="user"]')) return;
    if (current.nodeType === 3) {
      const value = current.nodeValue ?? '';
      if (!firstTextOnly || value.trim()) parts.push(value);
    } else for (const child of current.childNodes) {
      read(child);
      if (firstTextOnly && parts.length) break;
    }
  }
  read(node);
  return parts.join('').trim();
}
// Geometry and indexing need complete prompt bodies but only the presence of
// assistant content. Return-position witnesses must use the full version.
export function readTurns(roots?: ParentNode[], mode: 'full' | 'layout' = 'full'): Turn[] {
  const turns: Turn[] = [], seen = new Set<HTMLElement>();
  const mains = [...document.querySelectorAll('main')];
  const liveMains = mains.filter(main => {
    if (main.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    for (let ancestor: HTMLElement | null = main; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    if (getComputedStyle(main).display === 'contents') return true;
    const rect = main.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < innerWidth &&
      rect.bottom > 0 && rect.top < innerHeight;
  });
  for (const root of roots ?? (mains.length ? liveMains : [document.body])) {
    const candidates = [
      ...(root.nodeType === 1 && (root as HTMLElement).matches(selector) ? [root as HTMLElement] : []),
      ...root.querySelectorAll<HTMLElement>(selector),
    ];
    const owner = (node: HTMLElement) => node.closest(shellSelector) ?? node.closest('[data-turn-key]');
    const explicitBubbleOwners = new Set<Element>();
    for (const candidate of candidates) {
      if (!candidate.matches(bubbleSelector) || candidate.closest(excluded) || candidate.closest(assistantContainer) ||
        speakerLabel(candidate)) continue;
      const scope = owner(candidate);
      if (scope) explicitBubbleOwners.add(scope);
    }
    for (const candidate of candidates) {
      if (candidate.closest(excluded)) continue;
      // Preserve detached removals for the observation cache, but never read
      // a connected renderer copy hidden by a CSS ancestor.
      if (candidate.isConnected && (!candidate.getClientRects().length ||
        getComputedStyle(candidate).visibility === 'hidden')) continue;
      const shell = candidate.closest<HTMLElement>(shellSelector), group = candidate.closest<HTMLElement>('[data-turn-key]');
      const explicit = candidate.getAttribute('data-message-author-role') ?? candidate.getAttribute('data-conversation-role') ?? candidate.getAttribute('data-turn');
      const bubble = candidate.hasAttribute('data-user-message-bubble');
      const sentinel = candidate.hasAttribute('data-chatgpt-agent-turn-start');
      const role: Role | null = explicit === 'user' || explicit === 'assistant' ? explicit : bubble ? 'user' : sentinel ? 'assistant' : null;
      // A sent prompt can appear as a bare bubble before ChatGPT attaches its turn shell
      // or message ID. The bubble itself is an explicit user marker. Unidentified bubbles
      // are mounted-only until the renderer supplies stable identity.
      const liveUserBubble = role === 'user' && bubble && !!candidate.closest('main');
      if (!role || ((bubble || sentinel || candidate.hasAttribute('data-conversation-role')) && !group && !shell &&
        !liveUserBubble && !(candidate.hasAttribute('data-message-id') && explicit === role))) continue;
      if (role === 'user' && (candidate.closest(assistantContainer) || speakerLabel(candidate))) continue;
      // The role marker may be the sibling author label, not a second prompt.
      // When the turn has a real user bubble, extract only from that element.
      if (role === 'user' && !bubble && explicitBubbleOwners.has(owner(candidate)!)) continue;
      let node = candidate;
      if (candidate === shell) node = candidate.querySelector<HTMLElement>(role === 'user'
        ? '[data-message-author-role="user"], [data-conversation-role="user"], [data-user-message-bubble]'
        : '[data-message-author-role="assistant"], [data-conversation-role="assistant"]') ?? candidate;
      if (role === 'user') node = node.querySelector<HTMLElement>('[data-user-message-bubble]') ?? node;
      if (role === 'user' && node.parentElement?.closest('[data-message-author-role="assistant"], [data-conversation-role="assistant"], [data-turn="assistant"]')) continue;
      if (sentinel) {
        const content = candidate.closest<HTMLElement>('[data-conversation-role="assistant"], [data-message-author-role="assistant"]') ?? candidate.parentElement;
        // Empty sentinels and a shared user/assistant group are not return anchors.
        if (!content || content === group || !textOf(content, false, true) || content.matches(userMarker) || content.querySelector(userMarker)) continue;
        node = content;
      }
      if (seen.has(node)) continue;
      const body = textOf(node, role === 'user', mode === 'layout' && role === 'assistant');
      const text = role === 'user' && isSpeakerLabel(body) ? '' : body;
      if (role === 'assistant' && !text) continue;
      // A stable empty user placeholder is hydration, not evidence of an attachment.
      if (role === 'user' && !text && !node.querySelector(mediaSelector)) continue;
      if (node === shell && !text && !node.querySelector('img, video, audio, [data-user-message-bubble]')) continue;
      seen.add(node);
      const message = node.closest('[data-message-id]'), messageId = identity(message, 'data-message-id');
      const messageRole = message?.getAttribute('data-message-author-role') ?? message?.getAttribute('data-conversation-role') ?? message?.getAttribute('data-turn');
      const ownedMessage = message === node || messageRole === role || (role === 'user' && !!message?.hasAttribute('data-user-message-bubble'));
      const turnKey = identity(group, 'data-turn-key'), turnId = identity(shell, 'data-turn-id');
      const stableId = messageId && ownedMessage ? messageId : turnKey ? `turn-key:${role}:${turnKey}` : turnId ? `turn:${role}:${turnId}` : messageId ? `message:${role}:${messageId}` : null;
      turns.push({ node, role, stableId, slot: identity(shell, 'data-testid'), text: text || '〔附件或非文字提問〕' });
    }
  }
  return turns;
}
