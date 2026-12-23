export function buildNativeChatHandoffUrl(origin: string, code: string, from?: string): string {
  const destination = from === 'messages' ? '?destination=messages' : '';
  return `${origin}/auth/web-handoff${destination}#handoff=${encodeURIComponent(code)}`;
}
