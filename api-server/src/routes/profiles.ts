import { Router, type IRouter } from 'express';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { UpdateMyProfileBody, SetProfileFollowBody, UpdateSocialSettingsBody, UpdatePresenceBody, RequestProfileUploadBody, type ProfileBook } from '@workspace/api-zod';
import { route, parse, fail, viewer, requirePerson, transaction, uuid, postData } from '../lib/community';
import { personJson, personId, profileData, getSettings, socialNotify, pageCursor } from '../lib/social';
import { purchasedWriterBadgesSql } from '../lib/wallet-queries';
import { profileCanonicalObject, profileObject, profileSourceObject, profileUploadUrl, prepareProfileObject } from '../lib/bulletin-storage';
import { checkAndRecordProhibitedImage, prohibitedImageFailure } from '../lib/prohibited-images';
import { publicBook } from '../lib/book-access';
import { adminWrite, saveAdminSettings } from '../lib/admin';
import { UpdateMyVisibilityBody } from '@workspace/api-zod';
import { discoveryNeedle, searchExpression } from '../lib/discovery';
import { writerBadgesSql } from '../lib/writer-achievements';
import { isPlatformOwner } from '../lib/platform-owner';
import { assertDirectContactOpen, assertDirectProfileVisible, directContactOpenSql } from '../lib/direct-contact';
import { visualStoryMediaAccessUrl } from '../lib/bulletin-storage';

const router: IRouter = Router();
router.get('/social-settings', route(async (_req, res) => { res.json(await getSettings()); }));
router.put('/social-settings', route(async (req, res) => {
  const input = parse(UpdateSocialSettingsBody, req.body);
  res.json(await saveAdminSettings(req, input));
}));
router.get('/my-profile', route(async (req, res) => {
  const actor = await requirePerson(req); res.json(await profileData(actor.id, actor.id));
}));
router.patch('/my-profile/visibility', route(async (req, res) => {
  const input = parse(UpdateMyVisibilityBody, req.body);
  const id = await adminWrite(req, false, async (db, actor) => {
    await db.query('UPDATE community_users SET online_visible=$2 WHERE id=$1', [actor.id, input.visible]);
    return actor.id;
  });
  res.json(await profileData(id, id));
}));
router.patch('/my-profile', route(async (req, res) => {
  const actor = await requirePerson(req), input = parse(UpdateMyProfileBody, req.body);
  const nickname = input.nickname.trim(), handle = input.handle.trim().replace(/^@/, '').toLowerCase();
  if (!nickname || !/^[a-z0-9_.]{3,30}$/.test(handle)) return fail(400, 'Takma adını ve 3–30 karakterlik kullanıcı adını kontrol et.');
  const sourcesToDelete: string[] = [];
  try {
    await transaction(async (client) => {
      const before = (await client.query<{ nickname: string; handle: string | null; avatar: string | null; cover: string | null }>(
        'SELECT nickname,handle,avatar,cover FROM community_users WHERE id=$1 FOR UPDATE', [actor.id],
      )).rows[0];
      if (await isPlatformOwner(client, actor.id)
        && (nickname !== before.nickname || before.handle !== null && handle !== before.handle)) {
        return fail(403, 'Sahip hesabının takma adı ve kullanıcı adı sabittir.');
      }
      const values: Record<'avatar' | 'cover', string | null> = { avatar: before.avatar, cover: before.cover };
      for (const purpose of ['avatar', 'cover'] as const) {
        const id = purpose === 'avatar' ? input.avatarUploadId : input.coverUploadId;
        if (id === undefined) continue;
        let url: string | null = null;
        if (id !== null) {
          const upload = (await client.query<{ content_type: string; size: number; source_upload: boolean; sealed: boolean }>(
            'SELECT content_type,size,source_upload,sealed FROM profile_uploads WHERE id=$1 AND owner_id=$2 AND purpose=$3 FOR UPDATE',
            [uuid(id), actor.id, purpose],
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
          if (upload.source_upload) sourcesToDelete.push(id);
          await client.query(`UPDATE profile_uploads SET attached=true,sealed=true,source_upload=false,
            content_type='image/jpeg',size=$2 WHERE id=$1`, [id, image.length]);
          url = '/api/profile-media/' + id;
        }
        if (before[purpose] && before[purpose] !== url && before[purpose]?.startsWith('/api/profile-media/')) {
          const oldId = before[purpose]!.split('/').at(-1)!;
          await client.query('UPDATE profile_uploads SET attached=false WHERE id=$1 AND owner_id=$2', [oldId, actor.id]);
        }
        values[purpose] = url;
      }
      await client.query(`UPDATE community_users SET nickname=$2,handle=$3,bio=$4,quote=$5,avatar=$6,cover=$7 WHERE id=$1`,
        [actor.id, nickname, handle, input.bio.trim(), input.quote.trim(), values.avatar, values.cover]);
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') return fail(409, 'Bu kullanıcı adı zaten kullanılıyor.');
    throw error;
  }
  await Promise.all(sourcesToDelete.map(id => profileSourceObject(id).delete({ ignoreNotFound: true }).catch(() => {})));
  res.json(await profileData(actor.id, actor.id));
}));
router.get('/profiles', route(async (req, res) => {
  const search = discoveryNeedle(req.query.search).replace(/[%_\\]/g, '\\$&');
  const cursor = req.query.cursor ? personId(req.query.cursor) : null;
  const uid = viewer(req);
  const rows = (await pool.query(`SELECT u.id,u.nickname,u.avatar,${writerBadgesSql('u.id')} AS "writerBadges",
    ${purchasedWriterBadgesSql('u.id')} AS "purchasedWriterBadges" FROM community_users u
    WHERE (${searchExpression('u.nickname')} LIKE $1 OR ${searchExpression("coalesce(u.handle,'')")} LIKE $1)
    AND ($2::text IS NULL OR u.id<$2)
    AND ($3::text IS NULL OR ${directContactOpenSql('$3', 'u.id')})
    ORDER BY u.id DESC LIMIT 31`, ['%' + search + '%', cursor, uid])).rows;
  const items = rows.slice(0, 30);
  res.json({ items, nextCursor: rows.length > 30 ? items.at(-1).id : null });
}));
router.get('/profiles/:id', route(async (req, res) => { res.json(await profileData(personId(req.params.id), viewer(req))); }));
router.put('/profiles/:id/follow', route(async (req, res) => {
  const actor = await requirePerson(req), id = personId(req.params.id), input = parse(SetProfileFollowBody, req.body);
  if (id === actor.id) return fail(400, 'Kendini takip edemezsin.');
  if (!(await pool.query('SELECT 1 FROM community_users WHERE id=$1', [id])).rowCount) return fail(404, 'Profil bulunamadı.');
  await transaction(async (client) => {
    await assertDirectContactOpen(client, actor.id, id);
    if (input.following) {
      const created = await client.query('INSERT INTO profile_follows(follower_id,followed_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING follower_id', [actor.id, id]);
      if (created.rowCount) await socialNotify(client, id, actor.id, 'follow', `follow:${actor.id}:${randomUUID()}`);
    } else await client.query('DELETE FROM profile_follows WHERE follower_id=$1 AND followed_id=$2', [actor.id, id]);
  });
  res.json(await profileData(id, actor.id));
}));
router.get('/profiles/:id/connections', route(async (req, res) => {
  const id = personId(req.params.id), kind = req.query.kind;
  if (kind !== 'followers' && kind !== 'following') return fail(400, 'Liste türünü seç.');
  const uid = viewer(req);
  await assertDirectProfileVisible(pool, uid, id);
  const cursor = req.query.cursor ? personId(req.query.cursor) : null;
  const ownerColumn = kind === 'followers' ? 'followed_id' : 'follower_id';
  const peerColumn = kind === 'followers' ? 'follower_id' : 'followed_id';
  const rows = (await pool.query(`SELECT u.id,u.nickname,u.avatar FROM profile_follows f JOIN community_users u ON u.id=f.${peerColumn}
    WHERE f.${ownerColumn}=$1 AND ($2::text IS NULL OR u.id<$2)
      AND ($3::text IS NULL OR ${directContactOpenSql('$3', 'u.id')})
    ORDER BY u.id DESC LIMIT 31`, [id, cursor, uid])).rows;
  const items = rows.slice(0, 30);
  res.json({ items, nextCursor: rows.length > 30 ? items.at(-1).id : null });
}));
router.get('/profiles/:id/content', route(async (req, res) => {
  const id = personId(req.params.id), uid = viewer(req), tab = req.query.tab;
  await assertDirectProfileVisible(pool, uid, id);
  if (tab === 'books') {
    const cursor = req.query.cursor ? uuid(req.query.cursor) : null;
     const rows = (await pool.query<ProfileBook & { visualCoverMediaId: string | null }>(`SELECT b.id,b.title,
       ${personJson(true, '$2')} AS author,b.book_type AS "bookType",
       CASE WHEN b.book_type='visual_story' THEN NULL::text ELSE b.cover END AS cover,
       CASE WHEN b.book_type='visual_story' THEN array_to_string(vs.categories,' · ') ELSE b.genre END AS genre,
       extract(year from b.created_at)::int AS year,
       CASE WHEN b.book_type='visual_story' THEN
         (SELECT count(*)::int FROM visual_story_chapter_reads r JOIN visual_story_chapters c ON c.id=r.chapter_id
           WHERE c.book_id=b.id AND ${directContactOpenSql('$2','b.author_id')} AND ${directContactOpenSql('$2','r.reader_id')})
         ELSE (SELECT count(*)::int FROM book_reads WHERE book_id=b.id) END AS "readCount",
       vs.cover_media_id AS "visualCoverMediaId",${publicBook()} AS "isPublic"
       FROM authored_books b JOIN community_users u ON u.id=b.author_id
       LEFT JOIN visual_story_books vs ON vs.id=b.id WHERE b.author_id=$1 AND
      ($1=$2 OR ${publicBook()}) AND ($3::uuid IS NULL OR b.id<$3)
      ORDER BY b.id DESC LIMIT 16`, [id, uid, cursor])).rows;
     const books = await Promise.all(rows.slice(0, 15).map(async ({ visualCoverMediaId, ...book }) => ({
       ...book,
       cover: book.bookType === 'visual_story' && visualCoverMediaId
         ? await visualStoryMediaAccessUrl(visualCoverMediaId) : book.cover,
     })));
    return res.json({ books, bulletins: [], nextCursor: rows.length > 15 ? books.at(-1)!.id : null });
  }
  if (tab !== 'bulletins' && tab !== 'liked') return fail(400, 'İçerik türünü seç.');
  const cursor = pageCursor(req.query.cursor);
  const condition = tab === 'bulletins' ? 'p.author_id=$1' : 'EXISTS(SELECT 1 FROM bulletin_likes l WHERE l.post_id=p.id AND l.user_id=$1)';
  const rows = (await pool.query<{ id: string; created_at: Date }>(`SELECT p.id,p.created_at FROM bulletins p WHERE NOT p.moderation_hidden AND ${condition}
    AND ($2::timestamptz IS NULL OR (p.created_at,p.id)<($2::timestamptz,$3::uuid)) ORDER BY p.created_at DESC,p.id DESC LIMIT 16`, [id, cursor.date, cursor.id])).rows;
  const page = rows.slice(0, 15), last = page.at(-1);
  return res.json({ books: [], bulletins: await postData(page.map((p) => p.id), uid), nextCursor: rows.length > 15 && last ? `${last.created_at.toISOString()}|${last.id}` : null });
}));
router.post('/presence', route(async (req, res) => {
  const actor = await requirePerson(req), input = parse(UpdatePresenceBody, req.body);
  await pool.query('UPDATE community_users SET presence_active=$2,last_seen=now() WHERE id=$1', [actor.id, input.active]);
  res.status(204).end();
}));
router.post('/profile-uploads', route(async (req, res) => {
  const actor = await requirePerson(req), input = parse(RequestProfileUploadBody, req.body), id = randomUUID();
  const recent = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM profile_uploads WHERE owner_id=$1 AND created_at>now()-interval '1 hour'", [actor.id]);
  if (recent.rows[0].count >= 30) return fail(429, 'Fotoğraf yükleme sınırına ulaştın. Daha sonra tekrar dene.');
  const uploadURL = await profileUploadUrl(id);
  await pool.query(`INSERT INTO profile_uploads(id,owner_id,purpose,content_type,size,source_upload)
    VALUES($1,$2,$3,$4,$5,true)`, [id, actor.id, input.purpose, input.contentType, input.size]);
  res.json({ id, uploadURL });
}));
router.get('/profile-media/:id', route(async (req, res) => {
  const id = uuid(req.params.id);
  const image = (await pool.query<{ content_type: string; sealed: boolean; owner_id: string }>(
    'SELECT content_type,sealed,owner_id FROM profile_uploads WHERE id=$1 AND attached', [id],
  )).rows[0];
  if (!image) return fail(404, 'Fotoğraf bulunamadı.');
  await assertDirectProfileVisible(pool, viewer(req), image.owner_id);
  res.setHeader('Content-Type', image.sealed ? 'image/jpeg' : image.content_type); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private,no-store');
  const stream = (image.sealed ? profileCanonicalObject(id) : profileObject(id)).createReadStream();
  stream.on('error', () => { if (!res.headersSent) res.status(404).json({ error: 'Fotoğraf yüklenemedi.' }); else res.destroy(); });
  res.on('close', () => stream.destroy()); stream.pipe(res);
}));
export default router;
