export function safeNativePushPath(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null;
  if (/^\/web-purchase\?kind=book_promotion&bookId=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    return value;
  }
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  if (value === '/visual-stories' || value === '/visual-story-library'
    || new RegExp(`^/visual-story-editor/${uuid}$`, 'i').test(value)
    || new RegExp(`^/visual-story/${uuid}(?:\\?bolum=${uuid})?$`, 'i').test(value)
    || new RegExp(`^/visual-story/${uuid}/comments/${uuid}(?:\\?chapterId=${uuid})?$`, 'i').test(value)) {
    return value;
  }
  const allowed = [
    '/(tabs)/saved', '/authored-book/', '/people/', '/bulletin/', '/video/',
    '/chat/', '/book/', '/read/', '/premium', '/account-appeal', '/afilli-rules',
  ];
  return allowed.some((prefix) => value === prefix || value.startsWith(prefix)) ? value : null;
}

export function resolveExpoProjectId(configuredProjectId: unknown, serverProjectId: unknown): string | null {
  const value = [configuredProjectId, serverProjectId].find(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.trim().length > 0,
  );
  return value ?? null;
}
