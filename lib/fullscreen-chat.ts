/** Immersive media and chat routes hide the persistent five-button menu. */
export function isFullscreenChatPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '');
  return path === '/writer-chat' || path === '/community-chat' || path === '/ai-chat' || path === '/ozel'
    || /^\/chat\/[^/?#]+$/.test(path) || /^\/video\/[^/?#]+$/.test(path);
}
