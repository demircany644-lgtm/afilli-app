/** Immersive media, chat, and full-page Web routes hide the persistent five-button menu. */
export function isFullscreenChatPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '');
  return path === '/writer-chat' || path === '/community-chat' || path === '/android-web-chat' || path === '/android-web-premium' || path === '/web-purchase' || path === '/ai-chat' || path === '/ozel'
    || /^\/chat\/[^/?#]+$/.test(path) || /^\/video\/[^/?#]+$/.test(path)
    || /^\/visual-story\/[^/?#]+\/comments\/[^/?#]+$/.test(path);
}
