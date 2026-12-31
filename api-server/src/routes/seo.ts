import { createHash } from 'node:crypto';
import { Router, type IRouter } from 'express';
import {
  GetPublicSeoBookContentQueryParams,
  GetPublicSeoBookContentResponse,
  GetPublicSeoSitemapContentResponse,
} from '@workspace/api-zod';
import { pool } from '@workspace/db';
import { isSupportedLanguage } from '@workspace/reader-core';
import { route, fail, parse, uuid } from '../lib/community';
import { publicBook } from '../lib/book-access';
import { authoredBook } from '../lib/writer-service';
import { legacyChapterIds, plain } from '../lib/writer-document';
import { translateForPublicSeo } from '../lib/content-translation';
import { adminActor, adminWrite, audit } from '../lib/admin';
import {
  getEnabledPublicSeoLocales,
  getPublicSeoLocaleSettings,
  getPublicSeoTranslationHealth,
  PUBLIC_SEO_LOCALES,
} from '../lib/locale-schema';
import { z } from 'zod/v4';

const router: IRouter = Router();
const MAX_PUBLIC_CHAPTER_URLS = 250_000;
const UpdatePublicSeoLocalesBody = z.object({
  locales: z.array(z.object({
    language: z.enum(PUBLIC_SEO_LOCALES),
    enabled: z.boolean(),
  })).length(PUBLIC_SEO_LOCALES.length),
}).superRefine((value, context) => {
  if (new Set(value.locales.map((item) => item.language)).size !== PUBLIC_SEO_LOCALES.length) {
    context.addIssue({ code: 'custom', message: 'Each supported public locale must appear once.' });
  }
});

router.get('/seo/public-locales', route(async (_req, res) => {
  res.json({ enabledLocales: await getEnabledPublicSeoLocales() });
}));

router.get('/admin/seo/public-locales', route(async (req, res) => {
  await adminActor(req);
  res.json({ locales: await getPublicSeoLocaleSettings() });
}));

router.get('/admin/seo/public-locales/health', route(async (req, res) => {
  await adminActor(req);
  res.json({ locales: await getPublicSeoTranslationHealth() });
}));

router.put('/admin/seo/public-locales', route(async (req, res) => {
  const input = parse(UpdatePublicSeoLocalesBody, req.body);
  const saved = await adminWrite(req, false, async (db, actor) => {
    const before = await getPublicSeoLocaleSettings(db);
    for (const item of input.locales) {
      await db.query(`INSERT INTO public_seo_locale_settings(locale,enabled,updated_by,updated_at)
        VALUES($1,$2,$3,clock_timestamp())
        ON CONFLICT(locale) DO UPDATE SET enabled=excluded.enabled,
          updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
      [item.language, item.enabled, actor.id]);
    }
    const after = await getPublicSeoLocaleSettings(db);
    await audit(db, actor.id, 'settings.update', 'public_seo', 'locales',
      'Herkese açık SEO çeviri dilleri güncellendi.', { before, after });
    return after;
  });
  res.json({ locales: saved });
}));

async function limitPublicSeoMiss(key: string) {
  const digest = createHash('sha256').update(`public-seo-translation:${key}`).digest('hex');
  const result = await pool.query<{ count: number }>(`INSERT INTO afilli_auth_limits(key,count,expires_at)
    VALUES($1,1,now()+interval '15 minutes') ON CONFLICT(key) DO UPDATE
    SET count=CASE WHEN afilli_auth_limits.expires_at<=now() THEN 1 ELSE afilli_auth_limits.count+1 END,
    expires_at=CASE WHEN afilli_auth_limits.expires_at<=now()
      THEN now()+interval '15 minutes' ELSE afilli_auth_limits.expires_at END
    RETURNING count`, [digest]);
  if (result.rows[0].count > 2) fail(429, 'Translation retry limit reached for this public page.');
}

router.get('/seo/public-sitemap', route(async (_req, res) => {
  const rows = await pool.query<{
    id: string; publishedAt: Date | null; authorId: string;
    publishedData: { chapters?: Array<{ id?: string; status?: string }> } | null;
    legacyBody: string; legacyPublic: boolean;
  }>(`SELECT b.id,b.published_at AS "publishedAt",b.author_id AS "authorId",
      b.published_data AS "publishedData",
      CASE WHEN b.writer_data IS NULL THEN b.body ELSE '' END AS "legacyBody",
      (b.writer_data IS NULL AND EXISTS(
        SELECT 1 FROM bulletins legacy_share
        WHERE legacy_share.book_id=b.id AND NOT legacy_share.moderation_hidden
      )) AS "legacyPublic"
    FROM authored_books b
    WHERE b.book_type='normal' AND ${publicBook('b')}
    ORDER BY coalesce(b.published_at,b.created_at) DESC,b.id DESC
    LIMIT 50001`);
  if (rows.rows.length > 50_000) return fail(503, 'The public sitemap exceeds the configured book limit.');
  const books = rows.rows.map(row => ({
    id: row.id,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    chapterIds: row.publishedData?.chapters
      ?.filter(chapter => chapter.status === 'published' && typeof chapter.id === 'string')
      .map(chapter => chapter.id!) ?? (row.legacyPublic ? legacyChapterIds(row.id, row.legacyBody) : []),
  }));
  if (books.reduce((total, book) => total + book.chapterIds.length, 0) > MAX_PUBLIC_CHAPTER_URLS) {
    return fail(503, 'The public chapter sitemap exceeds the configured safe limit.');
  }
  res.json(GetPublicSeoSitemapContentResponse.parse({
    books,
    authors: [...new Set(rows.rows.map(row => row.authorId))],
    enabledLocales: await getEnabledPublicSeoLocales(),
  }));
}));

router.get('/seo/public-books/:id', route(async (req, res) => {
  const { language, chapterId: rawChapterId } = parse(GetPublicSeoBookContentQueryParams, req.query);
  const bookId = uuid(req.params.id);
  if (!isSupportedLanguage(language)) return fail(400, 'Unsupported public SEO language.');
  if (language !== 'tr' && PUBLIC_SEO_LOCALES.includes(language as typeof PUBLIC_SEO_LOCALES[number])
    && !(await getEnabledPublicSeoLocales()).includes(language as typeof PUBLIC_SEO_LOCALES[number])) {
    return fail(404, 'Public SEO translations are paused for this language.');
  }
  const book = await authoredBook(bookId, null);
  if (!book.published) return fail(404, 'Published book not found.');
  const chapters = Array.isArray(book.chapters) ? book.chapters : [];
  const genres = Array.isArray(book.genres) ? book.genres : [];
  const sourceTitle = typeof book.title === 'string' ? plain(book.title) : '';
  const rawDescription = typeof book.description === 'string' ? plain(book.description).trim() : '';
  const sourceDescription = rawDescription
    ? rawDescription
    : `${sourceTitle} — ${book.author.nickname} tarafından Afilli’de yayımlanmış kitap.`;
  const chapterId = rawChapterId ? uuid(rawChapterId) : null;
  const chapter = chapterId
    ? chapters.find(item => item.id === chapterId && item.status === 'published')
    : null;
  if (chapterId && !chapter) return fail(404, 'Published chapter not found.');
  const chapterLinks = chapters.filter(item => item.status === 'published').slice(0, 50);

  const sourceItems = [
    { id: `${bookId}:book:title`, text: sourceTitle },
    { id: `${bookId}:book:description`, text: sourceDescription },
    { id: `${bookId}:book:author`, text: book.author.nickname },
    ...genres.map((genre, index) => ({ id: `${bookId}:book:genre:${index}`, text: genre })),
    ...(!chapter ? chapterLinks : []).map(item => ({
      id: `${bookId}:chapter:${item.id}:title`,
      text: item.title,
    })),
    ...(chapter ? [
      { id: `${bookId}:chapter:${chapter.id}:title`, text: chapter.title },
      { id: `${bookId}:chapter:${chapter.id}:body`, text: plain(chapter.html) },
    ] : []),
  ];
  const sourceLanguage = typeof book.language === 'string' && book.language.trim()
    ? book.language.trim().slice(0, 40) : 'und';
  const sourceLanguageBase = sourceLanguage.toLowerCase().split('-')[0];
  const translated = sourceLanguageBase === language
    ? sourceItems.map(item => ({ ...item, sourceLanguage }))
    : await translateForPublicSeo(language, sourceItems,
      () => limitPublicSeoMiss(`${bookId}:${language}:${chapterId ?? 'book'}`));
  const text = new Map(translated.map(item => [item.id, item.text]));
  const body = chapter ? text.get(`${bookId}:chapter:${chapter.id}:body`) ?? '' : '';
  res.json(GetPublicSeoBookContentResponse.parse({
    bookId,
    title: text.get(`${bookId}:book:title`) ?? book.title,
    description: text.get(`${bookId}:book:description`) ?? sourceDescription,
    authorName: text.get(`${bookId}:book:author`) ?? book.author.nickname,
    coverUrl: book.coverUrl ?? null,
    genres: genres.map((genre, index) => text.get(`${bookId}:book:genre:${index}`) ?? genre),
    publishedAt: book.publishedAt ?? null,
    sourceLanguage: book.language,
    chapter: chapter ? {
      id: chapter.id,
      title: text.get(`${bookId}:chapter:${chapter.id}:title`) ?? chapter.title,
      body,
    } : null,
    chapters: (chapter ? [] : chapterLinks).map(item => ({
      id: item.id,
      title: text.get(`${bookId}:chapter:${item.id}:title`) ?? item.title,
    })),
  }));
}));

export default router;
