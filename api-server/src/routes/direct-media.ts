import { Router, type IRouter } from 'express';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { parseBuffer } from 'music-metadata';
import { pool } from '@workspace/db';
import { RequestDirectPhotoUploadBody, RequestDirectVoiceUploadBody } from '@workspace/api-zod';
import { route, requirePerson, parse, fail, uuid, transaction } from '../lib/community';
import { assertDirectContactOpen, assertDirectMessageMediaSender, member } from '../lib/direct-messages';
import { directPhotoObject, directPhotoUploadUrl } from '../lib/bulletin-storage';
import { expireDirectMedia, purgeDirectPhotoQueue } from '../lib/direct-media';
import { checkAndRecordProhibitedImage, prohibitedImageFailure } from '../lib/prohibited-images';

const router: IRouter = Router();
const MAX_DIRECT_VOICE_BYTES = 16 * 1024 * 1024;
const MAX_DIRECT_VOICE_MS = 40_000;
router.post('/conversations/:id/photo-uploads', route(async (req, res) => {
  const actor = await requirePerson(req), thread = uuid(req.params.id), input = parse(RequestDirectPhotoUploadBody, req.body);
  const upload = await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['direct-photo-upload:' + actor.id]);
    const pair = await member(thread, actor.id, client, true);
    await assertDirectContactOpen(client, actor.id, pair.user_low === actor.id ? pair.user_high : pair.user_low);
    await assertDirectMessageMediaSender(client, actor.id);
    const previous = (await client.query<{ id: string; ready: boolean; size: number; delete_requested_at: Date | null }>(
      'SELECT * FROM direct_message_uploads WHERE thread_id=$1 AND owner_id=$2 AND client_id=$3 FOR UPDATE', [thread, actor.id, input.clientId])).rows[0];
    if (previous) {
      if (previous.delete_requested_at) return fail(410, 'Fotoğrafın süresi dolmuş. Yeniden seçerek gönder.');
      if (previous.size !== input.size) return fail(409, 'Bu gönderimin fotoğrafı değiştirilemez.');
      return previous;
    }
    const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM direct_message_uploads WHERE owner_id=$1 AND created_at>now()-interval '24 hours'", [actor.id]);
    if (rows[0].n >= 200) return fail(429, 'Günlük fotoğraf sınırına ulaştın. Daha sonra tekrar dene.');
    const id = randomUUID();
    await client.query('INSERT INTO direct_message_uploads(id,thread_id,owner_id,client_id,size) VALUES($1,$2,$3,$4,$5)', [id, thread, actor.id, input.clientId, input.size]);
    return { id, ready: false };
  });
  const expiresAt = Date.now() + 900_000;
  if (!upload.ready && !(await pool.query(`UPDATE direct_message_uploads SET source_put_until=greatest(source_put_until,$2)
    WHERE id=$1 AND delete_requested_at IS NULL RETURNING id`, [upload.id, new Date(expiresAt + 60_000)])).rowCount) return fail(410, 'Fotoğraf silinmiş; yeniden seç.');
  res.json({ id: upload.id, ready: upload.ready, uploadUrl: upload.ready ? null : await directPhotoUploadUrl(upload.id, expiresAt) });
}));
router.post('/conversations/:id/voice-uploads', route(async (req, res) => {
  const actor = await requirePerson(req), thread = uuid(req.params.id), input = parse(RequestDirectVoiceUploadBody, req.body);
  const upload = await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['direct-voice-upload:' + actor.id]);
    const pair = await member(thread, actor.id, client, true);
    await assertDirectContactOpen(client, actor.id, pair.user_low === actor.id ? pair.user_high : pair.user_low);
    const previous = (await client.query<{ id: string; ready: boolean; size: number; content_type: string; duration_ms: number; delete_requested_at: Date | null }>(
      'SELECT * FROM direct_message_voice_uploads WHERE thread_id=$1 AND owner_id=$2 AND client_id=$3 FOR UPDATE',
      [thread, actor.id, input.clientId])).rows[0];
    if (previous) {
      if (previous.delete_requested_at) return fail(410, 'Ses kaydının süresi dolmuş. Yeniden kaydet.');
      if (previous.size !== input.size || previous.content_type !== input.contentType || previous.duration_ms !== input.durationMs)
        return fail(409, 'Bu gönderimin ses kaydı değiştirilemez.');
      return previous;
    }
    const { rows } = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM direct_message_voice_uploads WHERE owner_id=$1 AND created_at>now()-interval '24 hours'",
      [actor.id]);
    if (rows[0].n >= 200) return fail(429, 'Günlük sesli mesaj sınırına ulaştın. Daha sonra tekrar dene.');
    const id = randomUUID();
    await client.query(`INSERT INTO direct_message_voice_uploads(id,thread_id,owner_id,client_id,size,content_type,duration_ms)
      VALUES($1,$2,$3,$4,$5,$6,$7)`, [id, thread, actor.id, input.clientId, input.size, input.contentType, input.durationMs]);
    return { id, ready: false };
  });
  const expiresAt = Date.now() + 900_000;
  if (!upload.ready && !(await pool.query(`UPDATE direct_message_voice_uploads SET source_put_until=greatest(source_put_until,$2)
    WHERE id=$1 AND delete_requested_at IS NULL RETURNING id`, [upload.id, new Date(expiresAt + 60_000)])).rowCount)
    return fail(410, 'Ses kaydı silinmiş; yeniden kaydet.');
  res.json({ id: upload.id, ready: upload.ready, uploadUrl: upload.ready ? null : await directPhotoUploadUrl(upload.id, expiresAt) });
}));
router.post('/direct-voice-uploads/:id/complete', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id);
  const result = await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['direct-voice-upload:' + id]);
    const row = (await client.query<{ thread_id: string | null; owner_id: string | null; size: number; content_type: string; duration_ms: number; ready: boolean; delete_requested_at: Date | null }>(
      'SELECT * FROM direct_message_voice_uploads WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || row.owner_id !== actor.id || !row.thread_id) return fail(404, 'Ses kaydı bulunamadı.');
    await member(row.thread_id, actor.id, client);
    if (row.delete_requested_at) return fail(410, 'Ses kaydı silinmiş.');
    if (row.ready) return { id, durationMs: row.duration_ms };
    if (!['audio/mp4', 'audio/m4a', 'audio/wav'].includes(row.content_type)) return fail(400, 'Desteklenmeyen ses biçimi.');
    const source = directPhotoObject(`${id}/source`);
    const [meta] = await source.getMetadata();
    if (Number(meta.size) !== row.size || row.size < 1 || row.size > MAX_DIRECT_VOICE_BYTES) return fail(400, 'Ses dosyasının boyutu geçersiz.');
    const [bytes] = await source.download({ start: 0, end: MAX_DIRECT_VOICE_BYTES - 1 });
    if (bytes.length !== row.size || bytes.length > MAX_DIRECT_VOICE_BYTES) return fail(400, 'Ses dosyasının boyutu değişti.');
    const validAudio = row.content_type === 'audio/wav'
      ? bytes.length >= 44 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
      : bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp';
    if (!validAudio) return fail(400, 'Ses dosyasının biçimi doğrulanamadı.');
    let actualMs: number;
    try {
      const parsed = await parseBuffer(bytes, { mimeType: row.content_type === 'audio/m4a' ? 'audio/mp4' : row.content_type, size: bytes.length });
      if (!Number.isFinite(parsed.format.duration)) return fail(400, 'Ses kaydının süresi okunamadı.');
      actualMs = Math.round(parsed.format.duration! * 1000);
    } catch { return fail(400, 'Ses kaydının süresi okunamadı.'); }
    if (actualMs < 1_000 || actualMs > MAX_DIRECT_VOICE_MS) return fail(400, 'Sesli mesaj 1–40 saniye arasında olmalı.');
    if (Math.abs(actualMs - row.duration_ms) > 1_000) return fail(400, 'Ses kaydının süresi değişti. Yeniden kaydet.');
    await directPhotoObject(`${id}/audio`).save(bytes, { resumable: false, contentType: row.content_type === 'audio/m4a' ? 'audio/mp4' : row.content_type, metadata: { cacheControl: 'private, no-store' } });
    await client.query('UPDATE direct_message_voice_uploads SET ready=true,duration_ms=$2 WHERE id=$1', [id, actualMs]);
    return { id, durationMs: actualMs };
  });
  res.json(result);
}));
router.post('/direct-photo-uploads/:id/complete', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id);
  const result = await transaction(async client => {
    const row = (await client.query<{ thread_id: string | null; owner_id: string | null; size: number; ready: boolean; width: number; height: number; delete_requested_at: Date | null }>(
      'SELECT * FROM direct_message_uploads WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || row.owner_id !== actor.id || !row.thread_id) return fail(404, 'Fotoğraf bulunamadı.');
    await member(row.thread_id, actor.id, client);
    if (row.delete_requested_at) return fail(410, 'Fotoğraf silinmiş.');
    await assertDirectMessageMediaSender(client, actor.id);
    if (row.ready) return { id, width: row.width, height: row.height };
    const source = directPhotoObject(`${id}/source`);
    const [meta] = await source.getMetadata();
    if (Number(meta.size) !== row.size || row.size > 2097152) return fail(400, 'Fotoğraf boyutu geçersiz.');
    // Bound the actual download too: a signed source PUT could race the metadata
    // check and replace it with a much larger object.
    const [bytes] = await source.download({ start: 0, end: 2097152 });
    if (bytes.length !== row.size || bytes.length > 2097152) return fail(400, 'Fotoğraf boyutu geçersiz.');
    const image = sharp(bytes, { limitInputPixels: 16_000_000, animated: false }).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 86, mozjpeg: true });
    const { data, info } = await image.toBuffer({ resolveWithObject: true });
    const hit = await checkAndRecordProhibitedImage(actor.id, 'private_message', data);
    if (hit) prohibitedImageFailure(hit.id);
    await directPhotoObject(`${id}/image`).save(data, { resumable: false, contentType: 'image/jpeg', metadata: { cacheControl: 'private, no-store' } });
    await client.query('UPDATE direct_message_uploads SET ready=true,width=$2,height=$3 WHERE id=$1', [id, info.width, info.height]);
    return { id, width: info.width, height: info.height };
  });
  res.json(result);
}));
router.get('/direct-media/:id', route(async (req, res) => {
  const actor = await requirePerson(req), id = uuid(req.params.id);
  const voice = await pool.query<{ content_type: string }>(`SELECT v.content_type FROM direct_message_voice_uploads v
    JOIN direct_messages m ON m.id=v.message_id JOIN conversations c ON c.id=m.thread_id
    WHERE v.id=$1 AND v.ready AND v.delete_requested_at IS NULL AND v.purged_at IS NULL
      AND m.deleted_at IS NULL AND m.media_expired_at IS NULL AND m.created_at>now()-interval '7 days'
      AND (c.user_low=$2 OR c.user_high=$2)`, [id, actor.id]);
  if (voice.rowCount) {
    const contentType = voice.rows[0].content_type === 'audio/m4a' ? 'audio/mp4' : voice.rows[0].content_type;
    res.setHeader('Content-Type', contentType); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Pragma', 'no-cache');
    res.setHeader('Content-Disposition', 'inline');
    const stream = directPhotoObject(`${id}/audio`).createReadStream();
    stream.once('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
    res.once('close', () => stream.destroy());
    stream.pipe(res);
    return;
  }
  const permitted = await pool.query(`SELECT 1 FROM direct_message_uploads p
    JOIN direct_messages m ON m.photo_id=p.id JOIN conversations c ON c.id=m.thread_id
    WHERE p.id=$1 AND p.ready AND p.delete_requested_at IS NULL AND p.purged_at IS NULL
    AND m.deleted_at IS NULL AND m.media_expired_at IS NULL AND m.created_at>now()-interval '7 days'
    AND (c.user_low=$2 OR c.user_high=$2)`, [id, actor.id]);
  if (!permitted.rowCount) return fail(404, 'Fotoğraf bulunamadı veya süresi doldu.');
  res.setHeader('Content-Type', 'image/jpeg'); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Pragma', 'no-cache');
  const stream = directPhotoObject(`${id}/image`).createReadStream();
  stream.once('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
  res.once('close', () => stream.destroy());
  stream.pipe(res);
}));
router.post('/message-media/cleanup', route(async (req, res) => {
  const actor = await requirePerson(req);
  const moreExpired = await expireDirectMedia(actor.id);
  const result = await purgeDirectPhotoQueue();
  res.json({ ...result, hasMore: moreExpired || result.hasMore });
}));
export default router;
