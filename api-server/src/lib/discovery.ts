import { pool } from '@workspace/db';
import type { DiscoveryBookCard } from '@workspace/api-zod';
import { publicBook } from './book-access';
import { fail, uuid } from './community';
import { coverUrl } from './writer-document';
import { publicCommentCount } from './book-comment-query';
import { writerBadgesSql } from './writer-achievements';
import { purchasedWriterBadgesSql } from './wallet-queries';
import { premiumNameAvailabilitySql } from './premium-features';
import { expireBookPromotions } from './book-promotions';
import { staffIdentitySql } from './staff-styling';
import { directContactOpenSql } from './direct-contact';
import { visualStoryMediaAccessUrl } from './bulletin-storage';

type Sort = 'new' | 'read' | 'popular';
type Category = 'romantik' | 'gerilim-polisiye-gizem' | 'fantastik' | 'mafya-yeralti' | 'bilim-kurgu-distopya' | 'dram-hayat-hikayeleri'
  | 'ask-romani' | 'fantastik-bilim-kurgu' | 'polisiye-gerilim' | 'mafya' | 'psikolojik-iliskiler';
type Rank = DiscoveryBookCard & { a: number; b: number; visualCoverMediaId: string | null };
const CATEGORY_GENRES: Record<Category, readonly string[]> = {
  romantik: ['Romantik', 'Aşk'],
  'gerilim-polisiye-gizem': ['Gerilim', 'Polisiye', 'Gizem'],
  fantastik: ['Fantastik'],
  'mafya-yeralti': ['Mafya', 'Yeraltı Dünyası'],
  'bilim-kurgu-distopya': ['Bilim Kurgu', 'Distopya'],
  'dram-hayat-hikayeleri': ['Dram', 'Hayat Hikâyeleri', 'Anı', 'Biyografi'],
  'ask-romani': ['Aşk', 'Romantik'],
  'fantastik-bilim-kurgu': ['Fantastik', 'Bilim Kurgu'],
  'polisiye-gerilim': ['Polisiye', 'Gerilim'],
  mafya: ['Mafya'],
  'psikolojik-iliskiler': ['Psikoloji'],
};
const normalized = (sql: string) => `translate(lower(${sql}),'ıİğüşöçâîû','iigusocaiu')`;
const authorIdentity = staffIdentitySql('u.id');
export function discoveryNeedle(value: unknown) {
  return String(value ?? '').trim().slice(0, 100).toLocaleLowerCase('tr-TR')
    .replace(/[ıİğüşöçâîû]/g, c => ({ 'ı': 'i', 'İ': 'i', 'ğ': 'g', 'ü': 'u', 'ş': 's', 'ö': 'o', 'ç': 'c', 'â': 'a', 'î': 'i', 'û': 'u' })[c] ?? c);
}
export const searchExpression = normalized;
// Released snapshots only. No current manuscript/body is transferred in cards.
const cards = (viewerIdSql: string) => `SELECT b.id,
  CASE WHEN b.book_type='visual_story' THEN vs.title ELSE coalesce(b.published_data->>'title',b.title) END AS title,
  CASE WHEN b.book_type='visual_story' THEN vs.description ELSE coalesce(b.published_data->>'description','') END AS description,
  b.book_type AS "bookType",
  json_build_object('id',u.id,'nickname',u.nickname,'avatar',u.avatar,
    'staff',${authorIdentity.staff},'usernameColor',${authorIdentity.usernameColor},
    'isGuest',${authorIdentity.isGuest},'staffStyle',${authorIdentity.staffStyle},
    'writerBadges',${writerBadgesSql('u.id')},
    'purchasedWriterBadges',${purchasedWriterBadgesSql('u.id')},
    'premiumNameColor',(SELECT p.username_color FROM premium_style_preferences p WHERE p.user_id=u.id
      AND ${premiumNameAvailabilitySql('u.id', 'username_color')} LIMIT 1),
    'premiumNameEffect',(SELECT p.username_effect FROM premium_style_preferences p WHERE p.user_id=u.id
      AND ${premiumNameAvailabilitySql('u.id', 'username_effect')} LIMIT 1)) AS author,
  CASE WHEN b.book_type='visual_story' THEN NULL::text
    WHEN b.published_data IS NOT NULL THEN b.published_data->>'cover' ELSE b.cover END AS "coverUrl",
  CASE WHEN b.book_type='visual_story' THEN to_jsonb(vs.categories)
    ELSE coalesce(b.published_data->'genres','[]'::jsonb) END AS genres,
  vs.cover_media_id AS "visualCoverMediaId",
  date_trunc('milliseconds',coalesce(b.published_at,b.created_at,'1970-01-01'::timestamptz)) AS "publishedAt",
  CASE WHEN b.book_type='visual_story' THEN
    (SELECT count(*)::int FROM visual_story_chapters ch WHERE ch.book_id=b.id AND ch.status='published')
    ELSE CASE WHEN jsonb_typeof(b.published_data->'chapters')='array'
      THEN jsonb_array_length(b.published_data->'chapters') ELSE 0 END END AS "chapterCount",
  CASE WHEN b.book_type='visual_story' THEN
    (SELECT count(*)::int FROM visual_story_chapter_reads r JOIN visual_story_chapters c ON c.id=r.chapter_id
      WHERE c.book_id=b.id AND ${directContactOpenSql(viewerIdSql,'b.author_id')}
        AND ${directContactOpenSql(viewerIdSql,'r.reader_id')})
    ELSE (SELECT count(*)::int FROM book_reads r WHERE r.book_id=b.id) END AS "readCount",
  CASE WHEN b.book_type='visual_story' THEN
    (SELECT count(*)::int FROM visual_story_scene_likes l JOIN visual_story_scenes s ON s.id=l.scene_id
      JOIN visual_story_chapters c ON c.id=s.chapter_id
      WHERE c.book_id=b.id AND ${directContactOpenSql(viewerIdSql,'b.author_id')}
        AND ${directContactOpenSql(viewerIdSql,'l.user_id')})
    ELSE (SELECT count(*)::int FROM writer_likes l WHERE l.book_id=b.id) END AS "likeCount",
  CASE WHEN b.book_type='visual_story' THEN
    (SELECT count(*)::int FROM visual_story_scene_comments cm
      JOIN visual_story_scenes s ON s.id=cm.scene_id JOIN visual_story_chapters c ON c.id=s.chapter_id
      WHERE c.book_id=b.id AND NOT cm.moderation_hidden AND cm.deleted_at IS NULL
        AND ${directContactOpenSql(viewerIdSql,'b.author_id')}
        AND ${directContactOpenSql(viewerIdSql,'cm.author_id')})
    ELSE ${publicCommentCount()} END AS "commentCount"
  FROM authored_books b JOIN community_users u ON u.id=b.author_id
  LEFT JOIN visual_story_books vs ON vs.id=b.id
  WHERE ${publicBook()}`;
async function output({ a: _a, b: _b, ...row }: Rank) {
  const { visualCoverMediaId, ...card } = row;
  const image = card.bookType === 'visual_story' && visualCoverMediaId
    ? await visualStoryMediaAccessUrl(visualCoverMediaId)
    : coverUrl(card.coverUrl ?? null);
  return { ...card, publishedAt: new Date(row.publishedAt).toISOString(), coverUrl: image };
}
export async function discoveryBooks(sortValue: unknown, search: unknown, cursorValue: unknown, categoryValue?: unknown,
  viewerId: string | null = null) {
  const sort = String(sortValue ?? 'new') as Sort;
  if (!['new', 'read', 'popular'].includes(sort)) return fail(400, 'Geçersiz sıralama.');
  let category: Category | null = null;
  if (categoryValue !== undefined && categoryValue !== null) {
    if (typeof categoryValue !== 'string' || !Object.hasOwn(CATEGORY_GENRES, categoryValue)) return fail(400, 'Geçersiz kitap kategorisi.');
    category = categoryValue as Category;
  }
  const needle = discoveryNeedle(search);
  let cursor: { a: number; b: number; time: string; id: string; q: string; sort: Sort; category?: Category | null } | null = null;
  if (cursorValue) {
    try {
      if (typeof cursorValue !== 'string' || cursorValue.length > 2048) throw new Error();
      cursor = JSON.parse(Buffer.from(cursorValue, 'base64url').toString());
      if (!cursor || cursor.sort !== sort || cursor.q !== needle || !Number.isSafeInteger(cursor.a) || cursor.a < 0
        || !Number.isSafeInteger(cursor.b) || cursor.b < 0 || typeof cursor.time !== 'string'
        || !Number.isFinite(Date.parse(cursor.time)) || new Date(cursor.time).toISOString() !== cursor.time
        || (cursor.category ?? null) !== category) throw new Error();
      uuid(cursor.id);
    } catch { return fail(400, 'Liste konumu geçersiz. Listeyi yeniden aç.'); }
  }
  const rank = sort === 'read' ? ['"readCount"', '"likeCount"'] : sort === 'popular' ? ['"likeCount"', '"readCount"'] : ['0', '0'];
  const rows = (await pool.query<Rank>(`WITH cards AS (${cards('$7')}), ranked AS (
    SELECT *,${rank[0]}::int AS a,${rank[1]}::int AS b FROM cards
    WHERE ${normalized(`title || ' ' || (author->>'nickname') || ' ' || genres::text`)} LIKE $1 ESCAPE '\\'
      AND ($6::text[] IS NULL OR EXISTS(
        SELECT 1 FROM jsonb_array_elements_text(coalesce(genres,'[]'::jsonb)) AS genre_item(genre)
        WHERE genre_item.genre=ANY($6::text[]))))
    SELECT * FROM ranked WHERE ($2::timestamptz IS NULL OR
      (a,b,"publishedAt",id)<($3::int,$4::int,$2::timestamptz,$5::uuid))
    ORDER BY a DESC,b DESC,"publishedAt" DESC,id DESC LIMIT 21`,
  ['%' + needle.replace(/[%_\\]/g, '\\$&') + '%', cursor?.time ?? null, cursor?.a ?? 0, cursor?.b ?? 0, cursor?.id ?? null,
    category ? [...CATEGORY_GENRES[category]] : null, viewerId])).rows;
  const page = rows.slice(0, 20), last = page.at(-1);
  return { items: await Promise.all(page.map(output)), nextCursor: rows.length > 20 && last
    ? Buffer.from(JSON.stringify({ a: last.a, b: last.b, time: new Date(last.publishedAt).toISOString(), id: last.id, q: needle, sort, category })).toString('base64url') : null };
}
export async function promotedBooks(viewerId: string | null = null) {
  await expireBookPromotions();
  const rows = (await pool.query<Rank>(`WITH cards AS (${cards('$1')}), active AS (
      SELECT p.book_id,max(p.starts_at) AS starts_at,
        least(max(p.expires_at),max(b.removal_scheduled_at)) AS expires_at
      FROM book_promotion_requests p JOIN authored_books b ON b.id=p.book_id
      WHERE p.status='active' AND p.decision IN ('free','paid')
        AND p.decided_by IS NOT NULL AND p.decided_at IS NOT NULL
        AND p.starts_at<=clock_timestamp() AND p.expires_at>clock_timestamp()
      GROUP BY p.book_id
    )
    SELECT c.*,p.expires_at AS "recommendationExpiresAt",0::int AS a,0::int AS b FROM active p JOIN cards c ON c.id=p.book_id
     ORDER BY p.starts_at DESC,c.id DESC`, [viewerId])).rows;
  return Promise.all(rows.map(output));
}
export async function readerReadBooks(readerId: string) {
  const rows = (await pool.query<Rank>(`WITH cards AS (${cards('$1')}), recent AS (
    SELECT book_id,max(last_read) AS last_read FROM (
      SELECT book_id,created_at AS last_read FROM book_reads WHERE reader_id=$1
      UNION ALL
      SELECT c.book_id,r.created_at AS last_read FROM visual_story_chapter_reads r
        JOIN visual_story_chapters c ON c.id=r.chapter_id WHERE r.reader_id=$1
    ) reads GROUP BY book_id
  )
  SELECT c.*,0::int AS a,0::int AS b FROM cards c JOIN recent r ON r.book_id=c.id
  ORDER BY r.last_read DESC,c."publishedAt" DESC,c.id DESC`, [readerId])).rows;
  return Promise.all(rows.map(output));
}
export async function bookCards(idsValue: unknown, viewerId: string | null = null) {
  if (typeof idsValue !== 'string' || idsValue.length > 1200) return fail(400, 'Kitap listesi geçersiz.');
  const ids = [...new Set(idsValue.split(',').filter(Boolean))];
  if (ids.length > 30) return fail(400, 'Bir defada en fazla 30 kitap getirilebilir.');
  for (const id of ids) uuid(id);
  if (!ids.length) return [];
  const rows = (await pool.query<Rank>(`WITH cards AS (${cards('$2')}) SELECT *,0 AS a,0 AS b FROM cards WHERE id=ANY($1::uuid[])`,
    [ids, viewerId])).rows;
  return Promise.all(rows.map(output));
}
