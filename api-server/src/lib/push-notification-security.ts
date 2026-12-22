import { timingSafeEqual } from 'node:crypto';
import { digest } from './auth-crypto';

export function isAllowedWebPushEndpoint(value: string) {
  let endpoint: URL;
  try { endpoint = new URL(value); } catch { return false; }
  const allowedHost = endpoint.hostname === 'fcm.googleapis.com'
    || endpoint.hostname === 'updates.push.services.mozilla.com'
    || endpoint.hostname === 'web.push.apple.com'
    || endpoint.hostname.endsWith('.notify.windows.com');
  return endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password
    && !endpoint.port && allowedHost;
}

export function deviceProofMatches(storedHash: string, suppliedSecret: string) {
  if (!/^[a-f0-9]{64}$/i.test(storedHash)) return false;
  const stored = Buffer.from(storedHash, 'hex');
  const supplied = Buffer.from(digest(suppliedSecret), 'hex');
  return stored.length === supplied.length && timingSafeEqual(stored, supplied);
}
