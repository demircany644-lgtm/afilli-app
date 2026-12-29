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
    '/(tabs)/saved', '/authored-book/', '/people/', '/bulletin/', '/video/', '/feedback',
    '/chat/', '/book/', '/read/', '/premium', '/account-appeal', '/afilli-rules', '/okey',
  ];
  return allowed.some((prefix) => value === prefix || value.startsWith(prefix)) ? value : null;
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null;
}

export function nativeNotificationResponsePath(response: unknown) {
  const notification = objectValue(response)?.notification;
  const request = objectValue(notification)?.request;
  const content = objectValue(request)?.content;
  const data = objectValue(objectValue(content)?.data);
  return safeNativePushPath(data?.mobilePath);
}

export function createNativeNotificationResponseHandler(onNavigate: (path: string) => void) {
  const handledResponses = new Set<string>();

  return (response: unknown) => {
    const path = nativeNotificationResponsePath(response);
    if (!path) return false;

    const responseData = objectValue(response);
    const request = objectValue(objectValue(responseData?.notification)?.request);
    const content = objectValue(request?.content);
    const data = objectValue(content?.data);
    const notificationId = data?.notificationId;
    const identifier = notificationId ?? request?.identifier;
    const actionIdentifier = responseData?.actionIdentifier;
    const responseId = typeof identifier === 'string' && identifier.length > 0
      ? `${typeof notificationId === 'string' ? 'notification' : 'request'}\u0000${identifier}\u0000${typeof actionIdentifier === 'string' ? actionIdentifier : ''}`
      : null;
    if (responseId && handledResponses.has(responseId)) return false;

    if (responseId) {
      handledResponses.add(responseId);
      if (handledResponses.size > 128) {
        const oldest = handledResponses.values().next().value;
        if (oldest) handledResponses.delete(oldest);
      }
    }

    onNavigate(path);
    return true;
  };
}

export function resolveExpoProjectId(configuredProjectId: unknown, serverProjectId: unknown): string | null {
  const value = [configuredProjectId, serverProjectId].find(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.trim().length > 0,
  );
  return value ?? null;
}
