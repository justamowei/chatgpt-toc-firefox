import type { Position } from './core';

export const NATIVE_JUMP_TTL = 60_000;
export const NATIVE_MOUNT_WAIT = 6_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;

export function nativeMessageId(id: string): string | null {
  const key = id.startsWith('turn-key:user:') ? id.slice('turn-key:user:'.length) : id;
  return uuid.test(key) ? key : null;
}

export function nativeArrival(context: string, ...urls: (string | undefined)[]): string | null {
  for (const url of urls) if (url) {
    const address = new URL(url);
    const id = address.searchParams.get('messageId');
    if (address.origin + address.pathname === context && id && uuid.test(id)) return id;
  }
  return null;
}

export async function textVersion(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export interface NativeJump {
  context: string;
  id: string;
  messageId: string;
  requestId: string;
  version: string;
  position: Position | null;
  expanded: boolean;
}

type NativeMessage = { kind: 'native:prepare'; jump: NativeJump } |
  { kind: 'native:take'; context: string; messageId: string } |
  { kind: 'native:discard'; context: string; requestId: string };

function validPosition(value: unknown): value is Position {
  if (!value || typeof value !== 'object') return false;
  const position = value as Position;
  return Object.keys(value).every(key => ['id', 'offset', 'role', 'version', 'anchorId'].includes(key)) &&
    typeof position.id === 'string' && !!position.id && position.id.length <= 512 &&
    Number.isFinite(position.offset) && (position.role === 'user' || position.role === 'assistant') &&
    typeof position.version === 'string' && digest.test(position.version) &&
    (position.anchorId === undefined || typeof position.anchorId === 'string' && position.anchorId.length <= 512);
}

export function validNativeJump(value: unknown): value is NativeJump {
  if (!value || typeof value !== 'object') return false;
  const jump = value as NativeJump;
  return Object.keys(value).length === 7 && typeof jump.context === 'string' && jump.context.length <= 2048 &&
    typeof jump.id === 'string' && typeof jump.messageId === 'string' && nativeMessageId(jump.id) === jump.messageId &&
    typeof jump.requestId === 'string' && uuid.test(jump.requestId) &&
    typeof jump.version === 'string' && digest.test(jump.version) && typeof jump.expanded === 'boolean' &&
    (jump.position === null || validPosition(jump.position));
}

export function validNativeMessage(value: unknown): value is NativeMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const message = value as NativeMessage;
  if (message.kind === 'native:prepare') return Object.keys(value).length === 2 && validNativeJump(message.jump);
  if ((message.kind !== 'native:take' && message.kind !== 'native:discard') || Object.keys(value).length !== 3 ||
    typeof message.context !== 'string' || message.context.length > 2048) return false;
  const id = message.kind === 'native:take' ? message.messageId : message.requestId;
  return typeof id === 'string' && uuid.test(id);
}
