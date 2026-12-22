export const BOOK_SHARE_ORIGIN = 'https://afilli.site';

export function createBookShareDetails(input: {
  id: string;
  title: string;
  authorHandle: string;
  cover: string;
}) {
  const id = encodeURIComponent(input.id);
  const title = input.title.trim() || 'Adsız kitap';
  const handle = input.authorHandle.trim().replace(/^@+/, '') || 'afilli-yazari';
  const shareUrl = `${BOOK_SHARE_ORIGIN}/api/share/books/${id}`;
  const coverUrl = input.cover.startsWith('preset:')
    ? `${BOOK_SHARE_ORIGIN}/api/writer-covers/${encodeURIComponent(input.cover.slice(7))}.png`
    : /^https?:\/\//i.test(input.cover) ? input.cover
      : new URL(input.cover, BOOK_SHARE_ORIGIN).toString();
  return {
    title,
    authorHandle: `@${handle}`,
    canonicalUrl: `${BOOK_SHARE_ORIGIN}/kitap/${id}`,
    shareUrl,
    coverUrl,
    message: `${title}\nYazar: @${handle}`,
    text: `${title}\nYazar: @${handle}\nAfilli’de oku: ${shareUrl}`,
  };
}

export function createTelegramShareUrl(input: { title: string; authorHandle: string; shareUrl: string }) {
  const url = new URL('https://t.me/share/url');
  url.searchParams.set('url', input.shareUrl);
  url.searchParams.set('text', `${input.title}\nYazar: ${input.authorHandle}`);
  return url.toString();
}
