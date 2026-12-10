export function getAfilliWebOrigin(): string | null {
  const configured = (process.env.EXPO_PUBLIC_DOMAIN ?? '').trim();
  if (!configured) return null;

  const host = configured.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!host || /[/?#@]/.test(host)) return null;

  try {
    const url = new URL(`https://${host}`);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}
