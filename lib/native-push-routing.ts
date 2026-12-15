export function safeNativePushPath(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null;
  const allowed = [
    '/(tabs)/saved', '/authored-book/', '/people/', '/bulletin/', '/video/',
    '/chat/', '/book/', '/read/', '/premium', '/account-appeal', '/afilli-rules',
  ];
  return allowed.some((prefix) => value === prefix || value.startsWith(prefix)) ? value : null;
}
