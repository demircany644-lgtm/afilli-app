import type { Request, RequestHandler } from 'express';
import { authenticatedUserId } from './auth-session';
import { pool, type PoolClient } from '@workspace/db';
import type { Bulletin, BulletinComment, CommunityPerson, AuthoredBook, BulletinReaction } from '@workspace/api-zod';
import { publicBook } from './book-access';
import { writerBadgesSql } from './writer-achievements';
import { purchasedWriterBadgesSql } from './wallet-queries';
import { premiumNameAvailabilitySql } from './premium-features';
import { staffIdentitySql } from './staff-styling';
import { directContactOpenSql } from './direct-contact';
import type { z } from 'zod';

export const EMOJIS = ['❤️', '😍', '😂', '😮', '😢', '👏', '📖', '👍'];
export class CommunityError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: Record<string, string>) { super(message); }
}
export const fail = (status: number, message: string, code?: string, details?: Record<string, string>): never => {
  throw new CommunityError(status, message, code, details);
};
export function uuid(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return fail(400, 'Geçersiz kayıt.');
  return value;
}
export type Transaction = PoolClient;
export async function transaction<T>(fn: (client: Transaction) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result; }
  catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
export function viewer(req: Request) {
  const id = authenticatedUserId(req);
  if (req.header('X-Afilli-Actor') && req.header('X-Afilli-Actor') !== id) return fail(401, 'Hesabın değişti. İşlemi kendi hesabında yeniden dene.');
  return id;
}
export async function requirePerson(req: Request): Promise<CommunityPerson> {
  const id = viewer(req);
  if (!id) return fail(401, 'Devam etmek için giriş yap.');
  const found = await pool.query<CommunityPerson>('SELECT id,nickname,avatar FROM community_users WHERE id=$1', [id]);
  if (found.rows[0]) return found.rows[0];
  return fail(401, 'Hesabın bulunamadı. Yeniden giriş yap; mevcut kayıtların silinmedi.');
}
export const route = (fn: RequestHandler): RequestHandler => async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  try { await fn(req, res, next); }
  catch (error) {
    if (error instanceof CommunityError) {
      res.status(error.status).json({
        ...(error.details ?? {}),
        error: error.message,
        ...(error.code ? { code: error.code } : {}),
      });
      return;
    }
    const errorMessage = process.env.NODE_ENV !== 'production' && error instanceof Error
      ? error.message.replace(/Bearer\s+[A-Za-z0-9_-]{20,}/gi, 'Bearer [redacted]')
        .replace(/\b[A-Za-z0-9_-]{43,}\b/g, '[redacted]').slice(0, 300)
      : undefined;
    req.log.error({
      errorType: error instanceof Error ? error.name : 'Unknown',
      ...(errorMessage ? { errorMessage } : {}),
    }, 'İstek tamamlanamadı');
    res.status(500).json({ error: 'İşlem tamamlanamadı. Tekrar dene.' });
  }
};
export function parse<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) return fail(400, 'Alanları ve karakter sınırını kontrol et.');
  return result.data;
}
export async function postOwner(id: string, client: Transaction | typeof pool = pool) {
  const result = await client.query<{ author_id: string }>('SELECT author_id FROM bulletins WHERE id=$1 AND NOT moderation_hidden', [id]);
  return result.rows[0]?.author_id ?? fail(404, 'Bülten bulunamadı.');
}
export async function notify(_client: Transaction, _recipient: string, _actor: string, _kind: string, _postId: string, _commentId: string | null = null) {
  // Compatibility for bulletin actions: the inbox now contains only book
  // chapter/comment/reply events, never general bulletin activity.
}
const personIdentity = staffIdentitySql('u.id', '$2');
const PERSON_SQL = `json_build_object('id',u.id,'nickname',u.nickname,'avatar',u.avatar,
  'staff',${personIdentity.staff},'usernameColor',${personIdentity.usernameColor},
  'isGuest',${personIdentity.isGuest},'staffStyle',${personIdentity.staffStyle},
  'premiumNameColor',(SELECT p.username_color FROM premium_style_preferences p WHERE p.user_id=u.id
    AND ${premiumNameAvailabilitySql('u.id', 'username_color')} LIMIT 1),
  'premiumNameEffect',(SELECT p.username_effect FROM premium_style_preferences p WHERE p.user_id=u.id
    AND ${premiumNameAvailabilitySql('u.id', 'username_effect')} LIMIT 1))`;
const BOOK_SQL = (viewerIdSql: string) => {
  const bookAuthorIdentity = staffIdentitySql('bu.id', viewerIdSql);
  return `json_build_object('id',b.id,'title',b.title,'body','','coverUrl',b.cover,'cover',b.published_data->>'cover',
  'characters',coalesce(b.published_data->'characters','[]'::jsonb),'locations',coalesce(b.published_data->'locations','[]'::jsonb),
  'published',${publicBook()},'author',json_build_object('id',bu.id,'nickname',bu.nickname,'avatar',bu.avatar,
    'staff',${bookAuthorIdentity.staff},'usernameColor',${bookAuthorIdentity.usernameColor},
    'isGuest',${bookAuthorIdentity.isGuest},'staffStyle',${bookAuthorIdentity.staffStyle},
    'writerBadges',${writerBadgesSql('bu.id')},
     'purchasedWriterBadges',${purchasedWriterBadgesSql('bu.id')},
    'premiumNameColor',(SELECT p.username_color FROM premium_style_preferences p WHERE p.user_id=bu.id
      AND ${premiumNameAvailabilitySql('bu.id', 'username_color')} LIMIT 1),
    'premiumNameEffect',(SELECT p.username_effect FROM premium_style_preferences p WHERE p.user_id=bu.id
     AND ${premiumNameAvailabilitySql('bu.id', 'username_effect')} LIMIT 1)))`;
};
export async function bookData(id: string, viewerId: string | null = null): Promise<AuthoredBook> {
  const result = await pool.query<{ value: AuthoredBook }>(
    `SELECT ${BOOK_SQL('$2')} AS value FROM authored_books b JOIN community_users bu ON bu.id=b.author_id WHERE b.id=$1`, [id, viewerId],
  );
  return result.rows[0]?.value ?? fail(404, 'Kitap bulunamadı.');
}
export async function reactions(type: string, id: string, userId: string | null): Promise<BulletinReaction[]> {
  const targetAuthorSql = type === 'post'
    ? '(SELECT author_id FROM bulletins WHERE id=$2)'
    : '(SELECT author_id FROM bulletin_comments WHERE id=$2)';
  const result = await pool.query<BulletinReaction>(
    `SELECT emoji,count(*)::int AS count,coalesce(bool_or(user_id=$3),false) AS selected FROM bulletin_reactions
     WHERE target_type=$1 AND target_id=$2
       AND ($3::text IS NULL OR ${directContactOpenSql('$3', targetAuthorSql)})
       AND ${directContactOpenSql('$3', 'user_id')} GROUP BY emoji ORDER BY emoji`, [type, id, userId],
  );
  return result.rows;
}
export async function postData(ids: string[], userId: string | null): Promise<Bulletin[]> {
  if (!ids.length) return [];
  const result = await pool.query<Bulletin & { createdAt: Date; updatedAt: Date }>(
    `SELECT p.id,${PERSON_SQL} AS author,p.body,p.book_id AS "bookId",p.book_title AS "bookTitle",
       p.chapter_id AS "chapterId",p.chapter_title AS "chapterTitle",p.paragraph_index AS "paragraphIndex",
       p.paragraph_text AS "paragraphText",p.paragraph_image_url AS "paragraphImageUrl",
       p.deep_link AS "deepLink",p.share_type AS "shareType",p.source_platform AS "sourcePlatform",
       CASE WHEN b.id IS NULL THEN NULL ELSE p.quote_card END AS "quoteCard",
      coalesce((SELECT json_agg(json_build_object('id',x.id,'url','/api/bulletin-media/'||x.id) ORDER BY x.ord)
       FROM unnest(p.photo_ids) WITH ORDINALITY x(id,ord)),'[]') AS photos,
      CASE WHEN b.id IS NULL THEN NULL ELSE ${BOOK_SQL('$2')} END AS book,
      p.created_at AS "createdAt",p.updated_at AS "updatedAt",
      (SELECT count(*)::int FROM bulletin_likes l WHERE l.post_id=p.id
        AND ${directContactOpenSql('$2', 'p.author_id')}
        AND ${directContactOpenSql('$2', 'l.user_id')}) AS "likeCount",
      EXISTS(SELECT 1 FROM bulletin_likes l WHERE l.post_id=p.id AND l.user_id=$2
        AND ${directContactOpenSql('$2', 'p.author_id')}) AS liked,
      (SELECT count(*)::int FROM bulletin_comments c WHERE c.post_id=p.id AND NOT c.deleted AND NOT c.moderation_hidden
        AND ${directContactOpenSql('$2', 'p.author_id')}
        AND ${directContactOpenSql('$2', 'c.author_id')}) AS "commentCount",
      (p.author_id=$2) IS TRUE AS "canEdit"
     FROM bulletins p JOIN community_users u ON u.id=p.author_id
     LEFT JOIN authored_books b ON b.id=p.book_id AND (b.author_id=$2 OR ${publicBook()}) LEFT JOIN community_users bu ON bu.id=b.author_id
     WHERE p.id=ANY($1::uuid[]) AND NOT p.moderation_hidden ORDER BY p.created_at DESC,p.id DESC`, [ids, userId],
  );
  return Promise.all(result.rows.map(async (row) => ({
    ...row, createdAt: new Date(row.createdAt).toISOString(), updatedAt: new Date(row.updatedAt).toISOString(),
    reactions: await reactions('post', row.id, userId),
  })));
}
export async function commentsData(postId: string, userId: string | null): Promise<BulletinComment[]> {
  const result = await pool.query<BulletinComment & { createdAt: Date }>(
    `SELECT c.id,c.post_id AS "postId",
        CASE WHEN c.deleted OR c.moderation_hidden THEN json_build_object('id','deleted','nickname','','avatar',NULL)
          ELSE ${PERSON_SQL} END AS author,c.parent_id AS "parentId",c.depth,
       CASE WHEN c.deleted OR c.moderation_hidden THEN '' ELSE c.body END AS body,(c.deleted OR c.moderation_hidden) AS deleted,
       c.created_at AS "createdAt",(c.author_id=$2 AND NOT c.deleted AND NOT c.moderation_hidden) IS TRUE AS "canEdit",
       ((c.author_id=$2 OR p.author_id=$2) AND NOT c.deleted AND NOT c.moderation_hidden) IS TRUE AS "canDelete"
     FROM bulletin_comments c JOIN community_users u ON u.id=c.author_id JOIN bulletins p ON p.id=c.post_id
     WHERE c.post_id=$1 AND NOT p.moderation_hidden AND ${directContactOpenSql('$2', 'c.author_id')}
     ORDER BY c.created_at,c.id`, [postId, userId],
  );
  return Promise.all(result.rows.map(async (row) => ({
    ...row, createdAt: new Date(row.createdAt).toISOString(), reactions: await reactions('comment', row.id, userId),
  })));
}
