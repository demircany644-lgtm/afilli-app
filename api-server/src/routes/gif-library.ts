import { Router, type IRouter } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { RequestLibraryGifUploadBody, GetGifLibraryQueryParams, GetGifLibraryResponse, CompleteLibraryGifUploadResponse, type MessageGif } from '@workspace/api-zod';
import { route, parse, fail, requirePerson, uuid } from '../lib/community';
import { adminWrite, adminActor, audit } from '../lib/admin';
import { libraryGifObject, libraryGifUploadUrl, libraryGif, validateGifBytes, MAX_GIF_BYTES, type GifRecord } from '../lib/gif-library';

const KLIPY_MEDIA_HOSTS = new Set(['static.klipy.com', 'static1.klipy.com', 'static2.klipy.com']);

function isValidKlipyMediaUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && KLIPY_MEDIA_HOSTS.has(url.hostname)
      && !url.username && !url.password && !url.port;
  } catch {
    return false;
  }
}

type KlipyFile = { url?: string; width?: number; height?: number };
type KlipyItem = {
  type?: string;
  slug?: string;
  title?: string;
  file?: { sm?: { gif?: KlipyFile }; md?: { gif?: KlipyFile }; hd?: { gif?: KlipyFile } };
};
type KlipyResponse = { result?: boolean; data?: { data?: KlipyItem[]; has_next?: boolean } };

function mapServerKlipyPage(payload: KlipyResponse): { items: MessageGif[]; hasMore: boolean } {
  if (!payload?.result || !Array.isArray(payload.data?.data)) {
    throw fail(502, 'KLIPY yanıtı beklenen biçimde değil.');
  }
  const items: MessageGif[] = [];
  for (const item of payload.data.data) {
    if (item?.type !== 'gif' || typeof item.slug !== 'string' || !item.slug || item.slug.length > 250) continue;
    const file = item.file?.sm?.gif ?? item.file?.md?.gif ?? item.file?.hd?.gif;
    if (!file?.url || !isValidKlipyMediaUrl(file.url)
      || !Number.isInteger(file.width) || !Number.isInteger(file.height)
      || file.width! < 1 || file.height! < 1 || file.width! > 4000 || file.height! > 4000) continue;
    items.push({
      provider: 'klipy',
      id: item.slug,
      title: String(item.title ?? 'GIF').slice(0, 250),
      url: file.url,
      width: file.width!,
      height: file.height!,
      sourceUrl: `https://klipy.com/gifs/${encodeURIComponent(item.slug)}`,
      attribution: 'Powered by KLIPY',
      license: null,
    });
  }
  return { items, hasMore: payload.data?.has_next === true };
}

const router: IRouter = Router();
router.get('/gifs/klipy', route(async (req, res) => {
  const actor = await requirePerson(req);
  const key = (process.env.EXPO_PUBLIC_KLIPY_APP_KEY ?? '').trim();
  if (!key) return fail(503, 'GIF arama servisi şu anda yapılandırılmamış.');
  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
  const rawPage = Number(req.query.page ?? 1);
  const page = Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= 100 ? rawPage : 1;
  const customerId = createHash('sha256').update(`afilli-klipy-v1:${actor.id}`).digest('hex');
  const params = new URLSearchParams({
    page: String(page),
    per_page: '18',
    locale: 'tr',
    format_filter: 'gif',
    content_filter: 'high',
    customer_id: customerId,
  });
  if (rawQuery) params.set('q', rawQuery);
  const endpoint = `https://api.klipy.com/api/v1/${encodeURIComponent(key)}/gifs/${rawQuery ? 'search' : 'trending'}?${params}`;
  let response: Response;
  try {
    response = await fetch(endpoint, { signal: AbortSignal.timeout(15_000) });
  } catch {
    return fail(502, 'KLIPY servisine şu anda ulaşılamıyor. Biraz sonra tekrar dene.');
  }
  if (!response.ok) {
    if (response.status === 429) return fail(429, 'GIF arama sınırına ulaşıldı. Kısa süre sonra tekrar dene.');
    return fail(502, `KLIPY isteği tamamlanamadı (${response.status}).`);
  }
  const payload = await response.json().catch(() => null) as KlipyResponse | null;
  if (!payload) return fail(502, 'KLIPY yanıtı okunamadı.');
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(mapServerKlipyPage(payload));
}));

router.get('/gif-library', route(async (req, res) => {
  await requirePerson(req);
  const { offset = 0 } = parse(GetGifLibraryQueryParams, req.query);
  const rawLimit = Number(req.query.limit ?? 12);
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 60 ? rawLimit : 12;
  const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
  const rows = search
    ? (await pool.query<GifRecord>(
      'SELECT id,title,width,height FROM gif_library WHERE ready AND title ILIKE $1 ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3',
      [`%${search.replace(/[%_\\]/g, '\\$&')}%`, limit + 1, offset],
    )).rows
    : (await pool.query<GifRecord>(
      'SELECT id,title,width,height FROM gif_library WHERE ready ORDER BY created_at DESC,id DESC LIMIT $1 OFFSET $2',
      [limit + 1, offset],
    )).rows;
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(GetGifLibraryResponse.parse({ items: rows.slice(0, limit).map(libraryGif), nextOffset: rows.length > limit ? offset + limit : null }));
}));
router.post('/admin/gif-uploads', route(async (req, res) => {
  await adminActor(req);
  const input = parse(RequestLibraryGifUploadBody, req.body), title = input.title.trim();
  if (!title) return fail(400, 'GIF adı boş olamaz.');
  const row = await adminWrite(req, false, async (db, actor) => {
    const old = (await db.query<{ id: string; ready: boolean; size: number; title: string }>('SELECT id,ready,size,title FROM gif_library WHERE owner_id=$1 AND client_id=$2 FOR UPDATE', [actor.id, input.clientId])).rows[0];
    if (old) {
      if (old.size !== input.size || old.title !== title) return fail(409, 'Bu yükleme kimliği başka bir GIF için kullanılmış.');
      return old;
    }
    if ((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM gif_library WHERE owner_id=$1 AND created_at>now()-interval '24 hours'", [actor.id])).rows[0].n >= 100) return fail(429, 'Günlük 100 GIF yükleme sınırına ulaşıldı.');
    const id = randomUUID();
    await db.query('INSERT INTO gif_library(id,owner_id,client_id,title,size,object_path) VALUES($1,$2,$3,$4,$5,$6)', [id, actor.id, input.clientId, title, input.size, `gif-library/${id}`]);
    return { id, ready: false };
  });
  res.json({ id: row.id, ready: row.ready, uploadUrl: row.ready ? null : await libraryGifUploadUrl(row.id) });
}));
router.post('/admin/gif-uploads/:id/complete', route(async (req, res) => {
  await adminActor(req);
  const id = uuid(req.params.id);
  const result = await adminWrite(req, false, async (db, actor) => {
    const row = (await db.query<GifRecord & { owner_id: string; ready: boolean; size: number }>('SELECT * FROM gif_library WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || row.owner_id !== actor.id) return fail(404, 'GIF yüklemesi bulunamadı.');
    if (row.ready) return libraryGif(row);
    const source = libraryGifObject(id, 'source');
    let bytes: Buffer;
    try {
      const [meta] = await source.getMetadata();
      if (Number(meta.size) !== row.size || row.size > MAX_GIF_BYTES) return fail(400, 'GIF boyutu yükleme kaydıyla eşleşmiyor.');
      // A still-valid PUT can replace staging data. Bound the download itself.
      [bytes] = await source.download({ start: 0, end: MAX_GIF_BYTES });
    } catch (error) {
      if (typeof error === 'object' && error && 'status' in error) throw error;
      return fail(400, 'GIF dosyası henüz yüklenemedi. Yeniden dene.');
    }
    if (bytes.length !== row.size) return fail(400, 'GIF dosya boyutu geçersiz.');
    const dimensions = await validateGifBytes(bytes);
    // Never serve mutable staging files; later PUTs cannot replace this asset.
    await libraryGifObject(id, 'asset').save(bytes, { resumable: false, contentType: 'image/gif', metadata: { cacheControl: 'private, no-store' } });
    await db.query('UPDATE gif_library SET ready=true,width=$2,height=$3 WHERE id=$1', [id, dimensions.width, dimensions.height]);
    await audit(db, actor.id, 'gif.publish', 'gif', id, 'Ortak GIF koleksiyonuna eklendi.', { title: row.title, size: bytes.length });
    return libraryGif({ ...row, ...dimensions });
  });
  res.json(CompleteLibraryGifUploadResponse.parse(result));
}));
router.get('/gif-library/:id/media', route(async (req, res) => {
  await requirePerson(req);
  const id = uuid(req.params.id);
  if (!(await pool.query('SELECT 1 FROM gif_library WHERE id=$1 AND ready', [id])).rowCount) return fail(404, 'GIF bulunamadı.');
  res.setHeader('Content-Type', 'image/gif'); res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const stream = libraryGifObject(id, 'asset').createReadStream();
  stream.once('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
  res.once('close', () => stream.destroy()); stream.pipe(res);
}));
export default router;
