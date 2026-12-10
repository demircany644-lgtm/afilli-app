import { Router, type IRouter } from 'express';
import { pool } from '@workspace/db';
import { z } from 'zod/v4';
import {
  GetAfilliBotHistoryQueryParams,
  type AfilliBotDiagnosticEvent, type AfilliBotDiagnostics, type AfilliBotSettings,
} from '@workspace/api-zod';
import { route, requirePerson, parse, fail, transaction, uuid } from '../lib/community';
import { adminActor, adminWrite, audit } from '../lib/admin';
import { profileCanonicalObject, profileSourceObject, prepareProfileObject } from '../lib/bulletin-storage';
import { checkAndRecordProhibitedImage, prohibitedImageFailure } from '../lib/prohibited-images';
import { AFILLI_BOT_ID, AFILLI_BOT_MODEL } from '../lib/afilli-bot-identity';
import { getAfilliBotSettings, streamPrivateAfilliBotReply } from '../lib/afilli-bot-service';
import { assertCanCommunicate } from '../lib/account-restrictions';
import { notifyCommunityChat } from '../lib/community-chat-events';

const router: IRouter = Router();
const SendAfilliBotMessageBody = z.object({
  clientId: z.uuid(),
  content: z.string().trim().min(1).max(4000),
});
const UpdateAfilliBotSettingsBody = z.object({
  nickname: z.string().trim().min(1).max(40),
  greeting: z.string().trim().min(1).max(500),
  personality: z.string().trim().min(1).max(2000),
  avatarUploadId: z.uuid().nullable().optional(),
});

function historyCursor(value: unknown): { createdAt: string; id: string } | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 120) return fail(400, 'Mesaj geçmişi sırası geçersiz.');
  const [createdAt, id, extra] = value.split('|');
  if (!createdAt || !id || extra !== undefined || !Number.isFinite(Date.parse(createdAt))) return fail(400, 'Mesaj geçmişi sırası geçersiz.');
  return { createdAt: new Date(createdAt).toISOString(), id: uuid(id) };
}

router.get('/ai-bot/messages', route(async (req, res) => {
  const actor = await requirePerson(req);
  const { cursor } = parse(GetAfilliBotHistoryQueryParams, req.query);
  const before = historyCursor(cursor);
  const settings = await getAfilliBotSettings();
  const rows = (await pool.query<{ id: string; role: 'user' | 'assistant'; content: string; createdAt: Date }>(
    `SELECT id,role,content,created_at AS "createdAt" FROM ai_bot_private_messages
      WHERE owner_id=$1 AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))
      ORDER BY created_at DESC,id DESC LIMIT 51`,
    [actor.id, before?.createdAt ?? null, before?.id ?? null],
  )).rows;
  const page = rows.slice(0, 50);
  const last = page.at(-1);
  res.json({
    items: page.map(item => ({ ...item, createdAt: item.createdAt.toISOString() })),
    nextCursor: rows.length > 50 && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
    greeting: settings.greeting,
  });
}));

router.delete('/ai-bot/messages', route(async (req, res) => {
  const actor = await requirePerson(req);
  await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ai-bot-private-owner:${actor.id}`]);
    await db.query(`DELETE FROM ai_bot_requests WHERE owner_id=$1 AND scope='private'`, [actor.id]);
  });
  res.status(204).end();
}));

router.post('/ai-bot/messages', route(async (req, res) => {
  const actor = await requirePerson(req), input = parse(SendAfilliBotMessageBody, req.body);
  await transaction(db => assertCanCommunicate(db, actor.id, AFILLI_BOT_ID));
  await streamPrivateAfilliBotReply(actor.id, input.clientId, input.content, res);
}));

router.get('/admin/ai-bot/settings', route(async (req, res) => {
  await adminActor(req, pool, true);
  const row = (await pool.query<Omit<AfilliBotSettings, 'model' | 'configured'>>(`SELECT u.nickname,u.avatar,s.greeting,s.personality,s.updated_at AS "updatedAt"
    FROM community_users u CROSS JOIN ai_bot_settings s WHERE u.id=$1 AND s.id=true`, [AFILLI_BOT_ID])).rows[0];
  if (!row) return fail(503, 'Afilli Bot profili henüz hazır değil.');
  res.json({
    ...row,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    model: AFILLI_BOT_MODEL,
    configured: !!(process.env.AI_INTEGRATIONS_OPENAI_API_KEY && process.env.AI_INTEGRATIONS_OPENAI_BASE_URL),
  });
}));

router.put('/admin/ai-bot/settings', route(async (req, res) => {
  const input = parse(UpdateAfilliBotSettingsBody, req.body);
  const sourceUploads: string[] = [];
  const saved = await adminWrite(req, true, async (db, actor) => {
    const before = (await db.query<{ nickname: string; avatar: string | null; greeting: string; personality: string }>(
      `SELECT u.nickname,u.avatar,s.greeting,s.personality FROM community_users u CROSS JOIN ai_bot_settings s
       WHERE u.id=$1 AND s.id=true FOR UPDATE OF u,s`, [AFILLI_BOT_ID],
    )).rows[0];
    if (!before) return fail(503, 'Afilli Bot profili henüz hazır değil.');
    let avatar = before.avatar;
    if (input.avatarUploadId !== undefined) {
      let url: string | null = null;
      if (input.avatarUploadId !== null) {
        const id = uuid(input.avatarUploadId);
        const upload = (await db.query<{ content_type: string; size: number; source_upload: boolean; sealed: boolean }>(
          `SELECT content_type,size,source_upload,sealed FROM profile_uploads
           WHERE id=$1 AND owner_id=$2 AND purpose='avatar' AND NOT attached FOR UPDATE`, [id, actor.id],
        )).rows[0];
        if (!upload) return fail(403, 'Bu fotoğrafı kullanma yetkin yok.');
        let image: Buffer;
        try { image = await prepareProfileObject(id, upload.content_type, upload.size, upload.source_upload, upload.sealed); }
        catch { return fail(400, 'Fotoğraf yüklenemedi veya dosya geçersiz. Tekrar dene.'); }
        const hit = await checkAndRecordProhibitedImage(actor.id, 'profile', image);
        if (hit) prohibitedImageFailure(hit.id);
        await profileCanonicalObject(id).save(image, {
          resumable: false, contentType: 'image/jpeg', metadata: { cacheControl: 'private,no-store' },
        });
        if (upload.source_upload) sourceUploads.push(id);
        await db.query(`UPDATE profile_uploads SET owner_id=$2,attached=true,sealed=true,source_upload=false,
          content_type='image/jpeg',size=$3 WHERE id=$1`, [id, AFILLI_BOT_ID, image.length]);
        url = '/api/profile-media/' + id;
      }
      const previousId = before.avatar?.startsWith('/api/profile-media/') ? before.avatar.split('/').at(-1) : null;
      if (previousId && previousId !== input.avatarUploadId) {
        await db.query('UPDATE profile_uploads SET attached=false WHERE id=$1 AND owner_id=$2', [previousId, AFILLI_BOT_ID]);
      }
      avatar = url;
    }
    await db.query('UPDATE community_users SET nickname=$2,avatar=$3 WHERE id=$1',
      [AFILLI_BOT_ID, input.nickname.trim(), avatar]);
    await db.query(`UPDATE ai_bot_settings SET greeting=$1,personality=$2,updated_by=$3,updated_at=clock_timestamp()
      WHERE id=true`, [input.greeting.trim(), input.personality.trim(), actor.id]);
    await notifyCommunityChat(db, 'sync');
    await notifyCommunityChat(db, 'presence');
    await audit(db, actor.id, 'settings.update', 'ai_bot', AFILLI_BOT_ID, 'Afilli Bot profili ve yanıt biçimi güncellendi.',
      { nicknameChanged: input.nickname.trim() !== before.nickname, avatarChanged: avatar !== before.avatar,
        greetingChanged: input.greeting.trim() !== before.greeting, personalityChanged: input.personality.trim() !== before.personality });
    return { nickname: input.nickname.trim(), avatar, greeting: input.greeting.trim(), personality: input.personality.trim() };
  });
  await Promise.all(sourceUploads.map(id => profileSourceObject(id).delete({ ignoreNotFound: true }).catch(() => {})));
  res.json({ ...saved, model: AFILLI_BOT_MODEL,
    configured: !!(process.env.AI_INTEGRATIONS_OPENAI_API_KEY && process.env.AI_INTEGRATIONS_OPENAI_BASE_URL) });
}));

router.get('/admin/ai-bot/diagnostics', route(async (req, res) => {
  await adminActor(req, pool, true);
  const [totals, eventRows] = await Promise.all([
    pool.query<{ requests: number; successes: number; errors: number; promptTokens: number; completionTokens: number }>(`SELECT
      count(*)::int AS requests,
      count(*) FILTER (WHERE outcome='success')::int AS successes,
      count(*) FILTER (WHERE outcome='error')::int AS errors,
      coalesce(sum(prompt_tokens),0)::int AS "promptTokens",
      coalesce(sum(completion_tokens),0)::int AS "completionTokens"
      FROM ai_bot_diagnostics`),
    pool.query<AfilliBotDiagnosticEvent & { createdAt: Date }>(`SELECT id,scope,outcome,model,
      prompt_tokens AS "promptTokens",completion_tokens AS "completionTokens",latency_ms AS "latencyMs",
      error_code AS "errorCode",created_at AS "createdAt"
      FROM ai_bot_diagnostics ORDER BY created_at DESC,id DESC LIMIT 25`),
  ]);
  const totalsRow = totals.rows[0];
  const result: AfilliBotDiagnostics = {
    configured: !!(process.env.AI_INTEGRATIONS_OPENAI_API_KEY && process.env.AI_INTEGRATIONS_OPENAI_BASE_URL),
    model: AFILLI_BOT_MODEL,
    ...totalsRow,
    totalTokens: totalsRow.promptTokens + totalsRow.completionTokens,
    events: eventRows.rows.map(row => ({ ...row, createdAt: new Date(row.createdAt) })),
  };
  res.json(result);
}));

export default router;
