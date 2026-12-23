export const PUBLIC_WEB_ORIGIN = 'https://afilli.site';

export function isFirstPublicRelease(input: {
  action: string;
  previouslyPublished: boolean;
  publicationFirstAt: Date | string | null;
  publishedAt: Date | string | null;
  hasPublishedSnapshot: boolean;
  publicVisible: boolean;
}) {
  return (input.action === 'publish' || input.action === 'publishChapter')
    && !input.previouslyPublished
    && !input.publicationFirstAt
    && !input.publishedAt
    && !input.hasPublishedSnapshot
    && input.publicVisible;
}

export function publishedBookUrls(id: string, origin = PUBLIC_WEB_ORIGIN) {
  const encodedId = encodeURIComponent(id);
  return {
    canonicalUrl: new URL(`/kitap/${encodedId}`, origin).toString(),
    shareUrl: new URL(`/api/share/books/${encodedId}`, origin).toString(),
  };
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!);
}

export function createBookSharePreviewHtml(input: {
  id: string;
  title: string;
  description: string;
  authorHandle: string;
  coverUrl: string;
  origin?: string;
}) {
  const origin = input.origin ?? PUBLIC_WEB_ORIGIN;
  const urls = publishedBookUrls(input.id, origin);
  const imageUrl = new URL(input.coverUrl, origin);
  if (imageUrl.protocol !== 'https:' && imageUrl.protocol !== 'http:') {
    throw new Error('Book cover URL must use HTTP or HTTPS.');
  }
  const title = `${input.title} · Afilli`;
  const author = input.authorHandle.startsWith('@') ? input.authorHandle : `@${input.authorHandle}`;
  const description = input.description.trim()
    ? `${input.description.trim()} · Yazar: ${author}`
    : `${input.title} kitabını ${author} yazdı. Afilli’de oku.`;
  const redirect = JSON.stringify(urls.canonicalUrl).replaceAll('<', '\\u003c');
  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="robots" content="noindex,nofollow">
  <meta property="og:type" content="book">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:image" content="${escapeHtml(imageUrl.toString())}">
  <meta property="og:image:alt" content="${escapeHtml(`${input.title} kitap kapağı`)}">
  <meta property="og:url" content="${escapeHtml(urls.canonicalUrl)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta http-equiv="refresh" content="0;url=${escapeHtml(urls.canonicalUrl)}">
  <link rel="canonical" href="${escapeHtml(urls.canonicalUrl)}">
</head>
<body>
  <p>${escapeHtml(input.title)} · ${escapeHtml(author)}</p>
  <p><a href="${escapeHtml(urls.canonicalUrl)}">Kitabı Afilli Web’de aç</a></p>
  <script>window.location.replace(${redirect});</script>
</body>
</html>`;
}
