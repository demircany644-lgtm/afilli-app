import { parseBuffer } from 'music-metadata';
import sharp from 'sharp';
import { pool } from '@workspace/db';
import { communityChatObject } from './bulletin-storage';
import { fail, transaction } from './community';
import { notifyCommunityChat } from './community-chat-events';
import { logger } from './logger';
import { getChatMembershipFeatureLimit } from './community-chat-membership-service';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
export const MIN_COMMUNITY_CHAT_VOICE_MS = 1_000;
export const MAX_COMMUNITY_CHAT_VOICE_MS = 600_000;
export function isCommunityChatVoiceDurationMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= MIN_COMMUNITY_CHAT_VOICE_MS && value <= MAX_COMMUNITY_CHAT_VOICE_MS;
}

type Upload = {
  id: string;
  owner_id: string | null;
  kind: 'photo' | 'audio' | 'background';
  content_type: string;
  size: number;
  ready: boolean;
  duration_ms: number | null;
  source_put_until: Date;
  delete_requested_at: Date | null;
  purged_at: Date | null;
};

export function communityChatUploadLimit(kind: Upload['kind']) {
  return kind === 'audio' ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES;
}

export function isCommunityChatContentType(kind: Upload['kind'], value: string) {
  if (kind === 'audio') return value === 'audio/m4a' || value === 'audio/mp4' || value === 'audio/wav';
  return value === 'image/jpeg' || value === 'image/png' || value === 'image/webp';
}

export async function completeCommunityChatUpload(id: string, ownerId: string, isSuperAdmin: boolean) {
  return transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`community-chat-upload:${id}`]);
    const row = (await db.query<Upload>(
      'SELECT * FROM community_chat_uploads WHERE id=$1 FOR UPDATE', [id],
    )).rows[0];
    if (!row || row.owner_id !== ownerId) return fail(404, 'Yükleme bulunamadı.');
    if (row.kind === 'background' && !isSuperAdmin) return fail(403, 'Ortak arka plan yüklemesini yalnızca superadmin tamamlayabilir.');
    if (row.delete_requested_at || row.purged_at) return fail(410, 'Yükleme artık kullanılamıyor.');
    if (row.ready) return { id, ready: true, kind: row.kind, durationMs: row.duration_ms };
    if (!isCommunityChatContentType(row.kind, row.content_type)) return fail(400, 'Desteklenmeyen dosya türü.');

    const limit = communityChatUploadLimit(row.kind);
    const file = communityChatObject(`${id}/source`);
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size) !== row.size || row.size < 1 || row.size > limit) return fail(400, 'Dosya boyutu geçersiz.');
    const [bytes] = await file.download({ start: 0, end: limit - 1 });
    if (bytes.length !== row.size || bytes.length > limit) return fail(400, 'Dosya boyutu değişti.');

    let durationMs: number | null = null;
    if (row.kind === 'audio') {
      const validAudio = row.content_type === 'audio/wav'
        ? bytes.length >= 44 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
        : bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp';
      if (!validAudio) return fail(400, 'Ses dosyasının biçimi doğrulanamadı.');
      let duration: number | undefined;
      try {
        const parsed = await parseBuffer(bytes, { mimeType: row.content_type === 'audio/m4a' ? 'audio/mp4' : row.content_type, size: bytes.length });
        duration = parsed.format.duration;
      } catch {
        return fail(400, 'Ses dosyasının süresi okunamadı.');
      }
      durationMs = typeof duration === 'number' && Number.isFinite(duration) ? Math.round(duration * 1000) : null;
      if (durationMs === null || durationMs < MIN_COMMUNITY_CHAT_VOICE_MS) return fail(400, 'Sesli mesaj en az 1 saniye olmalı.');
      const premiumLimitSeconds = await getChatMembershipFeatureLimit(ownerId, 'voice_duration', db);
      const maxDurationMs = Math.min(MAX_COMMUNITY_CHAT_VOICE_MS, Math.max(60, premiumLimitSeconds ?? 60) * 1000);
      if (durationMs > maxDurationMs) {
        return fail(400, `Sesli mesaj en fazla ${Math.floor(maxDurationMs / 1000)} saniye olabilir.`);
      }
    } else {
      const validImage = row.content_type === 'image/jpeg' ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
        : row.content_type === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
      if (!validImage) return fail(400, 'Geçerli bir JPEG, PNG veya WebP fotoğraf seçin.');
      const image = await sharp(bytes, { failOn: 'error', limitInputPixels: 16_000_000, animated: false })
        .rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 86, mozjpeg: true }).toBuffer();
      if (!image.length || image.length > MAX_IMAGE_BYTES) return fail(400, 'İşlenmiş fotoğraf boyutu geçersiz.');
      await communityChatObject(`${id}/image`).save(image, {
        resumable: false, contentType: 'image/jpeg', metadata: { cacheControl: 'private,no-store' },
      });
    }
    await db.query('UPDATE community_chat_uploads SET ready=true,duration_ms=$2 WHERE id=$1', [id, durationMs]);
    return { id, ready: true, kind: row.kind, durationMs };
  });
}

async function removeUploadObjects(item: Upload) {
  await communityChatObject(`${item.id}/source`).delete({ ignoreNotFound: true });
  if (item.kind !== 'audio') await communityChatObject(`${item.id}/image`).delete({ ignoreNotFound: true });
}

export async function sweepCommunityChatMedia(remove = removeUploadObjects, onlyUploadIds: string[] | null = null) {
  return transaction(async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('community-chat-media-sweep'))");
    const expiring = await db.query<{ id: string }>(`UPDATE community_chat_uploads u SET delete_requested_at=now()
      FROM community_chat_messages m
      WHERE m.media_id=u.id AND m.deleted_at IS NULL AND m.media_expires_at<=now()
        AND u.kind='photo' AND u.delete_requested_at IS NULL
        AND ($1::uuid[] IS NULL OR u.id=ANY($1::uuid[])) RETURNING u.id`, [onlyUploadIds]);
    if (expiring.rows.length) {
      await db.query(`UPDATE community_chat_messages SET change_sequence=nextval('community_chat_messages_change_sequence_seq')
        WHERE media_id=ANY($1::uuid[]) AND deleted_at IS NULL`, [expiring.rows.map(row => row.id)]);
    }
    const expiredGifs = await db.query(`UPDATE community_chat_messages SET gif=NULL,
      change_sequence=nextval('community_chat_messages_change_sequence_seq')
      WHERE type='gif' AND deleted_at IS NULL AND media_expires_at<=now() AND gif IS NOT NULL
        AND ($1::uuid[] IS NULL OR media_id=ANY($1::uuid[]))`, [onlyUploadIds]);
    if (expiring.rows.length || expiredGifs.rowCount) await notifyCommunityChat(db);
    await db.query(`UPDATE community_chat_uploads u SET delete_requested_at=now()
      WHERE u.created_at<now()-interval '24 hours' AND u.delete_requested_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM community_chat_messages m WHERE m.media_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM community_chat_settings s WHERE s.background_upload_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM chat_room_themes s WHERE s.background_upload_id=u.id)
        AND ($1::uuid[] IS NULL OR u.id=ANY($1::uuid[]))`, [onlyUploadIds]);

    const batch = await db.query<Upload>(`SELECT * FROM community_chat_uploads
      WHERE source_put_until<=now() AND ($1::uuid[] IS NULL OR id=ANY($1::uuid[])) AND (
        (delete_requested_at IS NOT NULL AND purged_at IS NULL)
        OR (ready AND kind<>'audio' AND source_deleted_at IS NULL))
      ORDER BY coalesce(delete_requested_at,source_put_until),id
      LIMIT 25 FOR UPDATE SKIP LOCKED`, [onlyUploadIds]);
    let removed = 0, retryNeeded = false;
    for (const row of batch.rows) {
      try {
        if (row.delete_requested_at) {
          await remove(row);
          await db.query(`UPDATE community_chat_uploads SET source_deleted_at=now(),purged_at=now() WHERE id=$1`, [row.id]);
          removed++;
        } else {
          await communityChatObject(`${row.id}/source`).delete({ ignoreNotFound: true });
          await db.query('UPDATE community_chat_uploads SET source_deleted_at=now() WHERE id=$1', [row.id]);
        }
      } catch {
        retryNeeded = true;
        logger.warn({ warning: 'community_chat_media_cleanup_retry' }, 'Topluluk sohbeti medyası temizliği yeniden denenecek');
      }
    }
    const remaining = await db.query(`SELECT 1 FROM community_chat_uploads
      WHERE source_put_until<=now() AND delete_requested_at IS NOT NULL AND purged_at IS NULL
        AND ($1::uuid[] IS NULL OR id=ANY($1::uuid[])) LIMIT 1`, [onlyUploadIds]);
    return { removed, expiredPhotos: expiring.rowCount ?? 0, expiredGifs: expiredGifs.rowCount ?? 0,
      hasMore: !!remaining.rowCount || batch.rows.length === 25, retryNeeded };
  });
}
