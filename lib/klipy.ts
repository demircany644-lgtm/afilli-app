import type { MessageGif } from '@workspace/api-client-react';
import { fetch as expoFetch } from 'expo/fetch';

// Public, client-side application key by provider design. Never log request URLs or this value.
const key = (process.env.EXPO_PUBLIC_KLIPY_APP_KEY ?? '').trim();
const mediaHosts = ['static.klipy.com', 'static1.klipy.com', 'static2.klipy.com'];
export type KlipyOperation = 'trending' | 'search' | 'media' | 'share';
export type KlipyErrorCode = 'APP_KEY_MISSING' | 'NETWORK' | 'HTTP_ERROR' | 'INVALID_RESPONSE'
  | 'INVALID_RESULT' | 'SHARE_FAILED' | 'MEDIA_LOAD_FAILED';

export class KlipyClientError extends Error {
  constructor(public readonly errorCode: KlipyErrorCode, public readonly statusCode: number | null, message: string) {
    super(message);
    this.name = 'KlipyClientError';
  }
}

function klipyError(errorCode: KlipyErrorCode, message: string, statusCode: number | null = null) {
  return new KlipyClientError(errorCode, statusCode, message);
}

function endpoint(path: string) {
  if (!key) throw klipyError('APP_KEY_MISSING', 'Bu uygulama derlemesinde KLIPY erişim ayarı bulunmuyor. Uygulamanın yeni sürümle yeniden derlenmesi gerekiyor.');
  return `https://api.klipy.com/api/v1/${encodeURIComponent(key)}/gifs/${path}`;
}
function mapGif(item: any): MessageGif {
  // Never drop/reorder an unhandled ad or malformed result and pretend the feed is complete.
  if (item?.type !== 'gif') throw klipyError('INVALID_RESULT', 'KLIPY beklenmeyen bir içerik türü döndürdü. Sağlayıcıdaki reklam ve içerik ayarlarını kontrol edin.');
  const file = item.file?.sm?.gif ?? item.file?.md?.gif ?? item.file?.hd?.gif;
  const slug = item.slug;
  if (!file || typeof slug !== 'string' || !slug || slug.length > 250) throw klipyError('INVALID_RESULT', 'KLIPY geçerli GIF bilgisi döndürmedi.');
  let url: URL;
  try { url = new URL(file.url); } catch { throw klipyError('INVALID_RESULT', 'KLIPY medya bağlantısı geçersiz.'); }
  if (url.protocol !== 'https:' || !mediaHosts.includes(url.hostname) || url.username || url.password || url.port
    || !Number.isInteger(file.width) || !Number.isInteger(file.height) || file.width < 1 || file.height < 1 || file.width > 4000 || file.height > 4000) {
    throw klipyError('INVALID_RESULT', 'KLIPY medya biçimi desteklenmiyor.');
  }
  return { provider: 'klipy', id: slug, title: String(item.title ?? 'GIF').slice(0, 250),
    url: file.url, width: file.width, height: file.height, sourceUrl: `https://klipy.com/gifs/${encodeURIComponent(slug)}`,
    attribution: 'Powered by KLIPY', license: null };
}
export async function searchGifs(query: string, page: number, signal: AbortSignal, customerId: string): Promise<{ items: MessageGif[]; hasMore: boolean }> {
  const params = new URLSearchParams({ page: String(page), per_page: '18', customer_id: customerId, locale: 'tr', format_filter: 'gif', content_filter: 'high' });
  if (query.trim()) params.set('q', query.trim());
  // Resolve configuration before the network catch so a missing build-time key
  // cannot be mistaken for an internet connection problem.
  const url = endpoint(query.trim() ? 'search' : 'trending') + '?' + params;
  let response: Response;
  try { response = await expoFetch(url, { signal, credentials: 'omit' }); }
  catch (e) { if (signal.aborted) throw e; throw klipyError('NETWORK', 'KLIPY’ye bağlanılamadı. İnternet bağlantısını kontrol edip tekrar dene.'); }
  if (!response.ok) {
    const detail = response.status === 429
      ? 'istek sınırına ulaşıldı'
      : response.status === 401 || response.status === 403
        ? 'erişim reddedildi; üretim erişimi ve sağlayıcı onayını kontrol edin'
        : 'istek tamamlanamadı';
    throw klipyError('HTTP_ERROR', `KLIPY ${detail} (HTTP ${response.status}).`, response.status);
  }
  let payload: any;
  try { payload = await response.json(); }
  catch { throw klipyError('INVALID_RESPONSE', 'KLIPY yanıtı okunamadı.'); }
  if (!payload.result || !Array.isArray(payload.data?.data)) throw klipyError('INVALID_RESPONSE', 'KLIPY yanıtı beklenen biçimde değil.');
  return { items: payload.data.data.map(mapGif), hasMore: payload.data.has_next === true };
}
export async function notifyGifShared(gif: MessageGif, query: string, customerId: string, signal?: AbortSignal): Promise<void> {
  if (gif.provider !== 'klipy') return;
  const url = endpoint('share/' + encodeURIComponent(gif.id));
  let response: Response;
  try { response = await expoFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customer_id: customerId, q: query }), credentials: 'omit', signal }); }
  catch (error) {
    if (signal?.aborted) throw error;
    throw klipyError('NETWORK', 'KLIPY paylaşım kaydı iletilemedi.');
  }
  if (!response.ok) throw klipyError('HTTP_ERROR', `KLIPY paylaşım isteği tamamlanamadı (HTTP ${response.status}).`, response.status);
  let payload: any;
  try { payload = await response.json(); }
  catch { throw klipyError('INVALID_RESPONSE', 'KLIPY paylaşım yanıtı okunamadı.'); }
  if (!payload.result) throw klipyError('SHARE_FAILED', 'KLIPY paylaşım kaydı kabul edilmedi.');
}
