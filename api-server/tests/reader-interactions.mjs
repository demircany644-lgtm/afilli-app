import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) throw new Error('Synthetic development fixtures only');
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
async function cleanup(fixture) {
  for (const id of fixture.users) assert.match(id, /^af_test_[a-f0-9]{32}$/);
  await pool.query('DELETE FROM social_notifications WHERE recipient_id=ANY($1::text[]) OR actor_id=ANY($1::text[])', [fixture.users]);
  await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[])', [fixture.users]);
    if (fixture.copyIds?.length) await pool.query('DELETE FROM authored_books WHERE id=ANY($1::uuid[]) AND author_id=ANY($2::text[])', [fixture.copyIds, fixture.users]);
  await pool.query('DELETE FROM authored_books WHERE id=$1 AND author_id=ANY($2::text[])', [fixture.bookId, fixture.users]);
  await pool.query('DELETE FROM writer_book_deletions WHERE owner_id=ANY($1::text[])', [fixture.users]);
  for (const table of ['afilli_auth_codes','afilli_auth_sessions','afilli_auth_accounts'])
    await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::text[])`, [fixture.users]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [fixture.users]);
}
const fileIndex = process.argv.indexOf('--cleanup');
if (fileIndex >= 0) {
  try {
    const file = process.argv[fileIndex + 1];
    assert.match(file ?? '', /^generated-artifacts\/reader-social-[a-f0-9-]+\.json$/);
    const url = new URL('../../../' + file, import.meta.url), fixture = JSON.parse(await readFile(url, 'utf8'));
    await cleanup(fixture); await unlink(url); console.log('PASS social reader fixture removed');
  } finally { await pool.end(); }
} else {
  const users = Array.from({ length: 5 }, () => 'af_test_' + randomUUID().replaceAll('-', ''));
  const [author, reader, other, admin, spammer] = users, bookId = randomUUID(), chapterId = randomUUID(), secondId = randomUUID(), draftId = randomUUID();
  const tag = randomUUID(), password = `Synthetic-${randomUUID()}`, emails = users.map((_, i) => `reader-social-${i}-${tag}@example.com`);
  const fixture = { users, bookId, author, reader, admin, email: emails[1], adminEmail: emails[3], password, chapterId, secondId, copyIds: [] };
  let keep = false, checks = 0;
  async function api(path, token = null, method = 'GET', data, expected = 200, extra = {}) {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra }, body: data === undefined ? undefined : JSON.stringify(data) });
    assert.equal(response.status, expected, `${method} ${path}: ${await response.clone().text()}`); checks++;
    return expected === 204 ? null : response.json();
  }
  try {
    const hash = await hashPassword(password);
    for (const [i, id] of users.entries()) {
      await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `Okur${i}-${tag.slice(0, 7)}`]);
      await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified,role)
        VALUES($1,$2,$3,true,$4)`, [id, emails[i], hash, id === admin ? 'admin' : 'user']);
    }
    await pool.query('UPDATE community_users SET avatar=$2 WHERE id=$1', [reader, `https://example.invalid/${tag}.png`]);
    const tokens = [];
    for (let i = 0; i < users.length; i++) tokens.push((await api('/auth/login', null, 'POST', { email: emails[i], password })).token);
    const [a, r, o, m, s] = tokens;
    const guideCharacter = { id: randomUUID(), name: 'Ada', role: 'Başkahraman', desc: 'Kurgusal test karakteri.' };
    const guideLocation = { id: randomUUID(), name: 'Eski istasyon', role: 'Mekân', desc: 'Kurgusal test mekânı.' };
    let document = { title: `Sosyal okuma ${tag.slice(0, 7)}`, description: 'Geçici geliştirme kontrolü', cover: 'preset:forest',
      genres: ['Roman'], ageRating: 'all', completion: 'ongoing', language: 'Türkçe',
      characters: [guideCharacter], locations: [guideLocation], chapters: [
        { id: chapterId, title: 'Birinci bölüm', html: '<h2>Başlık</h2><p>İlk paragraf.</p><p>Tekrar.</p><p>Tekrar.</p><p>Son paragraf.</p>', status: 'published' },
        { id: secondId, title: 'İkinci bölüm', html: '<p>Başka bölüm.</p>', status: 'published' },
        { id: draftId, title: 'Gizli taslak', html: '<p>Yayınlanmamış içerik.</p>', status: 'draft' },
      ] };
    let revision = 0;
    const unownedPhoto = { ...document, chapters: document.chapters.map((chapter, index) => index ? chapter : ({
      ...chapter, image: `/api/writer-media/${randomUUID()}`,
    })) };
    await api(`/writer-books/${bookId}`, a, 'PUT', {
      document: unownedPhoto, expectedRevision: revision, saveId: randomUUID(), localId: bookId,
    }, 403);
    const externalPhoto = { ...document, chapters: document.chapters.map((chapter, index) => index ? chapter : ({
      ...chapter, image: 'https://example.com/photo.jpg',
    })) };
    await api(`/writer-books/${bookId}`, a, 'PUT', {
      document: externalPhoto, expectedRevision: revision, saveId: randomUUID(), localId: bookId,
    }, 400);
    const publish = async () => {
      const saved = await api(`/writer-books/${bookId}`, a, 'PUT', { document, expectedRevision: revision, saveId: randomUUID(), localId: bookId });
      const review = await api(`/writer-books/${bookId}/review`, a, 'POST', { copyrightAccepted: true });
      await pool.query(`UPDATE writer_book_reviews SET status='approved',reviewer_id=$2,reviewed_at=clock_timestamp()
        WHERE id=$1 AND status='pending'`, [review.id, admin]);
      const released = await api(`/writer-books/${bookId}/publication`, a, 'POST', { action: 'publish', expectedRevision: saved.revision });
      revision = released.revision;
    };
    await publish();
    const publishedBook = await api(`/authored-books/${bookId}`, r);
    assert.deepEqual(publishedBook.characters, [guideCharacter], 'published character guide persists');
    assert.deepEqual(publishedBook.locations, [guideLocation], 'published location guide persists');
    if (process.argv.includes('--entities-only')) {
      console.log('PASS published character and location guide persistence');
    } else {
    const chapter = (id = chapterId, token = r) => api(`/authored-books/${bookId}/chapters/${id}/interactions`, token);
    const readChapter = (id = chapterId, token = r, expected = 200) =>
      api(`/authored-books/${bookId}/chapters/${id}/read`, token, 'POST', undefined, expected);
    const like = (token, paragraphId, liked = true, expected = 200, id = chapterId) =>
      api(`/authored-books/${bookId}/chapters/${id}/interactions`, token, 'PUT', { paragraphId, liked }, expected);
    const applaud = (token, applauded = true, expected = 200, id = chapterId, platform = 'native') =>
      api(`/authored-books/${bookId}/chapters/${id}/applause`, token, 'PUT', { applauded }, expected, { 'X-Afilli-Client': platform });
    const highlight = (token, paragraphId, highlighted = true, expected = 200, id = chapterId, platform = 'native') =>
      api(`/authored-books/${bookId}/chapters/${id}/paragraphs/${paragraphId}/highlight`, token, 'PUT', { highlighted }, expected, { 'X-Afilli-Client': platform });
    const rate = (token, rating, expected = 200, platform = 'native') =>
      api(`/authored-books/${bookId}/rating`, token, 'PUT', { rating }, expected, { 'X-Afilli-Client': platform });
    const add = (token, body, chapter = chapterId, paragraphId = null, parentId = null, clientId = randomUUID(), expected = 200) =>
      api(`/authored-books/${bookId}/comments`, token, 'POST', { body, chapterId: chapter, paragraphId, parentId, clientId }, expected);
    const list = (scope, id = chapterId, paragraphId, cursor) => api(`/authored-books/${bookId}/comment-threads?` +
      new URLSearchParams({ scope, ...(id ? { chapterId: id } : {}), ...(paragraphId ? { paragraphId } : {}), ...(cursor ? { cursor } : {}) }), r);
    let meta = await chapter();
    assert.equal(meta.contentHash, createHash('sha256').update(document.chapters[0].html).digest('hex'));
    assert.equal(meta.applauseCount, 0);
    assert.equal(meta.applauded, false);
    assert.equal(meta.paragraphs.every(paragraph => paragraph.highlighted === false), true);
    const emptyRating = await api(`/authored-books/${bookId}/rating`);
    assert.deepEqual(emptyRating, { bookId, averageRating: 0, ratingCount: 0, rating: null });
    await rate(null, 5, 401);
    await rate(a, 5, 403);
    await rate(r, 0, 400);
    await rate(r, 5.5, 400);
    let rating = await rate(r, 5, 200, 'web');
    assert.deepEqual([rating.averageRating, rating.ratingCount, rating.rating], [5, 1, 5]);
    assert.equal((await api(`/authored-books/${bookId}/rating`, o)).rating, null);
    assert.equal((await rate(r, 3)).ratingCount, 1, 'changing a rating keeps one row per account');
    const concurrentRatingWrites = await Promise.all([rate(r, 2, 200, 'web'), rate(r, 4)]);
    assert.ok(concurrentRatingWrites.every(result => result.ratingCount === 1));
    rating = await api(`/authored-books/${bookId}/rating`, r);
    assert.equal(rating.ratingCount, 1);
    assert.equal(rating.averageRating, rating.rating);
    await rate(o, 4);
    rating = await api(`/authored-books/${bookId}/rating`, r);
    assert.equal(rating.ratingCount, 2);
    assert.equal(rating.averageRating, Math.round(((rating.rating + 4) / 2) * 10) / 10);
    await readChapter(chapterId, null, 401);
    assert.equal((await readChapter()).readCount, 1);
    assert.equal((await readChapter()).readCount, 1);
    assert.equal((await readChapter(chapterId, o)).readCount, 2);
    const simultaneousReads = await Promise.all([readChapter(chapterId, s), readChapter(chapterId, s)]);
    assert.deepEqual(simultaneousReads.map(result => result.readCount), [3, 3], 'simultaneous same-reader requests count once');
    const beforeAuthorRead = (await chapter()).readCount;
    assert.equal((await readChapter(chapterId, a)).readCount, beforeAuthorRead, 'book author reads are excluded');
    assert.equal((await readChapter(secondId)).readCount, 1, 'each chapter has an independent daily count');
    assert.equal((await chapter()).readCount, 3);
    assert.equal(meta.paragraphs.length, 5);
    const p = meta.paragraphs.find(p => p.quote === 'İlk paragraf.'), dup = meta.paragraphs.find(p => p.quote === 'Tekrar.');
    assert.ok(p?.id && dup?.id);
    const highlightWrites = await Promise.all([highlight(r, p.id, true, 200, chapterId, 'web'), highlight(r, p.id, true)]);
    assert.ok(highlightWrites.every(result => result.paragraphs.find(item => item.id === p.id).highlighted));
    assert.equal((await chapter(chapterId, r)).paragraphs.find(item => item.id === p.id).highlighted, true, 'same account sees the saved highlight on another client');
    assert.equal((await chapter(chapterId, o)).paragraphs.find(item => item.id === p.id).highlighted, false, 'paragraph highlights are private to their owner');
    assert.equal((await chapter()).paragraphs.find(x => x.path === p.path).id, p.id);
    const otherParagraph = (await chapter(secondId)).paragraphs[0];
    await api(`/authored-books/${bookId}/chapters/${draftId}/interactions`, r, 'GET', undefined, 404);
    await like(null, null, true, 401); await like(r, otherParagraph.id, true, 404);
    await applaud(null, true, 401);
    await applaud(r, true, 404, draftId);
    await highlight(null, otherParagraph.id, true, 401);
    await highlight(r, otherParagraph.id, true, 404);
    const applauses = await Promise.all([applaud(r, true, 200, chapterId, 'web'), applaud(r, true)]);
    assert.deepEqual(applauses.map(result => result.applauseCount), [1, 1], 'retries across clients count one applause');
    assert.equal((await chapter(chapterId, o)).applauded, false, 'applause selection is account-private');
    assert.equal((await chapter(chapterId, o)).applauseCount, 1, 'applause total is public');
    assert.equal((await applaud(r, false)).applauseCount, 0);
    assert.equal((await like(r, null)).likeCount, 1);
    let chapterLikeNotices = (await api('/book-notifications', a)).items.filter(n =>
      n.kind === 'book_like' && n.bookId === bookId && n.chapterId === chapterId);
    assert.equal(chapterLikeNotices.length, 1);
    assert.deepEqual(chapterLikeNotices[0].actor, {
      id: reader, nickname: `Okur1-${tag.slice(0, 7)}`, avatar: `https://example.invalid/${tag}.png`,
    });
    assert.ok(chapterLikeNotices[0].body.includes('Birinci bölüm'));
    assert.equal((await like(r, null)).likeCount, 1);
    assert.equal((await like(r, null, false)).likeCount, 0);
    await like(r, null, true);
    chapterLikeNotices = (await api('/book-notifications', a)).items.filter(n =>
      n.kind === 'book_like' && n.bookId === bookId && n.chapterId === chapterId);
    assert.equal(chapterLikeNotices.length, 1, 'retries and later likes cannot duplicate the chapter event');
    await like(r, null, false);
    assert.equal((await like(r, p.id)).paragraphs.find(x => x.id === p.id).likeCount, 1);
    assert.equal((await like(r, p.id)).paragraphs.find(x => x.id === p.id).likeCount, 1);
    assert.equal((await chapter(secondId)).likeCount, 0);
    assert.equal((await chapter(chapterId, null)).paragraphs.find(x => x.id === p.id).liked, false);
    const ca = await add(r, 'Birinci bölüme yorum'), cb = await add(r, 'İkinci bölüme yorum', secondId);
    const general = await add(r, 'Kitap geneline yorum', null);
    const rootClient = randomUUID(), root = await add(r, 'Paragraf konuşması', chapterId, p.id, null, rootClient);
    assert.equal((await add(r, 'Paragraf konuşması', chapterId, p.id, null, rootClient)).id, root.id);
    const reply = await api(`/authored-books/${bookId}/comments`, a, 'POST', { clientId: randomUUID(), body: 'Yazarın yanıtı', parentId: root.id });
    const nested = await add(r, 'İç içe yanıt', chapterId, p.id, reply.id);
    const duplicateComment = await add(r, 'Tekrarlanan paragrafa yorum', chapterId, dup.id);
    assert.equal(reply.paragraphId, p.id); assert.equal(reply.chapterId, chapterId);
    assert.deepEqual((await list('chapter')).items.map(x => x.id), [ca.id]);
    assert.deepEqual((await list('chapter', secondId)).items.map(x => x.id), [cb.id]);
    assert.deepEqual((await list('paragraph', chapterId, p.id)).items.map(x => x.id), [root.id]);
    assert.deepEqual((await list('book', null)).items.map(x => x.id), [general.id]);
    assert.equal((await chapter()).commentCount, 5); assert.equal((await chapter()).chapterCommentCount, 1);
    const originalSnapshot = await api(`/authored-books/${bookId}`, r);
    await api(`/writer-books/${bookId}/copy`, o, 'POST', { clientRequestId: randomUUID() }, 404);
    await api(`/writer-books/${bookId}/copy`, null, 'POST', { clientRequestId: randomUUID() }, 401);
    const copyRequestId = randomUUID();
    const copied = await api(`/writer-books/${bookId}/copy`, a, 'POST', { clientRequestId: copyRequestId, sourcePlatform: 'web' });
    fixture.copyIds.push(copied.id);
    const retriedCopy = await api(`/writer-books/${bookId}/copy`, a, 'POST', { clientRequestId: copyRequestId });
    assert.equal(retriedCopy.id, copied.id, 'retry returns the same independent copy');
    assert.notEqual(copied.id, bookId);
    assert.equal(copied.publication, 'draft');
    assert.equal(copied.sourcePlatform, 'web');
    assert.equal(copied.document.title, document.title);
    assert.equal(copied.document.chapters.length, document.chapters.length);
    assert.deepEqual(copied.document.chapters.map(ch => ch.html), document.chapters.map(ch => ch.html));
    assert.ok(copied.document.chapters.every(ch => ch.status === 'draft'));
    assert.equal(new Set(copied.document.chapters.map(ch => ch.id)).size, copied.document.chapters.length);
    assert.ok(copied.document.chapters.every(ch => !document.chapters.some(old => old.id === ch.id)));
    await api(`/writer-books/${copied.id}`, o, 'GET', undefined, 404);
    await api(`/authored-books/${copied.id}`, r, 'GET', undefined, 404);
    await api(`/authored-books/${copied.id}/chapters/${copied.document.chapters[0].id}/interactions`, r, 'GET', undefined, 404);
    const editedCopyDocument = structuredClone(copied.document);
    editedCopyDocument.title = 'Bağımsız kopya düzenlendi';
    const editedCopy = await api(`/writer-books/${copied.id}`, a, 'PUT', {
      document: editedCopyDocument, expectedRevision: copied.revision, saveId: randomUUID(), localId: copied.id,
    });
    assert.equal(editedCopy.document.title, 'Bağımsız kopya düzenlendi');
    const retriedAfterEdit = await api(`/writer-books/${bookId}/copy`, a, 'POST', { clientRequestId: copyRequestId, sourcePlatform: 'app' });
    assert.equal(retriedAfterEdit.id, copied.id);
    assert.equal(retriedAfterEdit.sourcePlatform, 'web', 'copy retries preserve the original source');
    assert.equal(retriedAfterEdit.document.title, 'Bağımsız kopya düzenlendi', 'a late retry does not overwrite copy edits');
    const stillOriginal = await api(`/authored-books/${bookId}`, r);
    assert.deepEqual(stillOriginal.chapters.map(ch => ch.id), originalSnapshot.chapters.map(ch => ch.id));
    assert.equal(stillOriginal.title, originalSnapshot.title);
    assert.equal((await chapter()).likeCount, meta.likeCount);
    assert.equal((await chapter()).commentCount, 5);
    await api(`/authored-books/${bookId}/comment-threads?` + new URLSearchParams({
      scope: 'paragraph', chapterId: secondId, paragraphId: p.id,
    }), r, 'GET', undefined, 404);
    await add(r, 'Wrong paragraph', secondId, p.id, null, randomUUID(), 400);
    await add(r, 'Wrong parent', chapterId, dup.id, root.id, randomUUID(), 400);
    await api(`/writer-comments/${root.id}`, a, 'PATCH', { body: 'Not mine' }, 403);
    await api(`/writer-comments/${root.id}`, a, 'DELETE', undefined, 403);
    await api(`/writer-comments/${root.id}/reaction`, o, 'PUT', { reaction: 'like' });
    const reacted = await api(`/writer-comments/${root.id}/reaction`, o, 'PUT', { reaction: 'like' });
    assert.equal(reacted.reactions.find(x => x.reaction === 'like').count, 1);
    assert.equal((await api(`/writer-comments/${nested.id}/path`, r))[0].paragraphId, p.id);
    const authorInbox = await api('/book-notifications', a), readerInbox = await api('/book-notifications', r);
    assert.ok(authorInbox.items.some(x => x.commentId === root.id && x.chapterId === chapterId));
    assert.ok(readerInbox.items.some(x => x.commentId === reply.id && x.kind === 'comment_reply'));
    if (process.argv.includes('--prepare-fixture')) {
      Object.assign(fixture, { paragraphId: p.id, duplicateParagraphId: dup.id, rootId: root.id, replyId: reply.id, nestedId: nested.id, chapterCommentId: ca.id });
      const file = `generated-artifacts/reader-social-${randomUUID()}.json`;
      await writeFile(new URL('../../../' + file, import.meta.url), JSON.stringify(fixture));
      keep = true; console.log('BROWSER_FIXTURE=' + file);
    } else {
      await api('/admin/reader-reports', r, 'GET', undefined, 403);
      await api(`/writer-comments/${root.id}/reports`, r, 'POST', { reason: 'spam' }, 400);
      const report = await api(`/writer-comments/${reply.id}/reports`, r, 'POST', { reason: 'abuse', details: 'Kontrol amaçlı bildirim' });
      assert.equal((await api(`/writer-comments/${reply.id}/reports`, r, 'POST', { reason: 'spam' })).id, report.id);
      assert.ok((await api('/admin/reader-reports', m)).items.some(x => x.id === report.id));
      await api(`/admin/reader-reports/${report.id}`, r, 'PATCH', { action: 'hide' }, 403);
      assert.equal((await api(`/admin/reader-reports/${report.id}`, m, 'PATCH', { action: 'hide' })).status, 'hidden');
      await api(`/admin/reader-reports/${report.id}`, m, 'PATCH', { action: 'hide' });
      await api(`/writer-comments/${nested.id}/path`, r, 'GET', undefined, 404);
      assert.equal((await pool.query('SELECT id FROM writer_comments WHERE id=ANY($1::uuid[])', [[reply.id, nested.id]])).rowCount, 2);
      const dismissed = await api(`/writer-comments/${ca.id}/reports`, o, 'POST', { reason: 'other' });
      assert.equal((await api(`/admin/reader-reports/${dismissed.id}`, m, 'PATCH', { action: 'dismiss' })).status, 'dismissed');
      assert.ok((await list('chapter')).items.some(x => x.id === ca.id));
      // Unique text keeps its identity after an insertion; duplicates are conservatively archived.
      document = { ...document, chapters: document.chapters.map(c => c.id === chapterId ? { ...c, html: '<p>Yeni eklenen paragraf.</p>' + c.html } : c) };
      await publish(); meta = await chapter();
      assert.equal(meta.paragraphs.find(x => x.quote === p.quote).id, p.id);
      assert.ok(meta.archived.some(x => x.id === dup.id));
      assert.ok(meta.paragraphs.filter(x => x.quote === 'Tekrar.').every(x => x.id !== dup.id && x.commentCount === 0));
      document = { ...document, chapters: document.chapters.map(c => c.id === chapterId ? { ...c, html: c.html.replace('İlk paragraf.', 'Değişen paragraf.') } : c) };
      await publish(); meta = await chapter();
      assert.ok(meta.archived.some(x => x.id === p.id && x.commentCount === 1 && x.highlighted));
      await add(r, 'No new roots on stale text', chapterId, p.id, null, randomUUID(), 409);
      await like(r, p.id, true, 409);
      await like(r, p.id, false);
      await highlight(r, p.id, true, 409);
      assert.equal((await highlight(r, p.id, false)).archived.find(x => x.id === p.id).highlighted, false, 'an owner can remove a stale archived highlight without moving it');
      const archivedReply = await add(a, 'Arşivdeki konuşmaya yanıt', chapterId, p.id, root.id);
      await api(`/writer-comments/${root.id}`, r, 'PATCH', { body: 'Arşiv yorumu düzenlendi' });
      await api(`/writer-comments/${root.id}`, r, 'DELETE');
      assert.ok((await list('paragraph', chapterId, p.id)).items.some(x => x.id === root.id && x.deleted));
      assert.equal((await api(`/writer-comments/${archivedReply.id}/path`, a)).at(-1).body, 'Arşivdeki konuşmaya yanıt');
      // Persisted anti-spam survives deletion and idempotent retries don't count twice.
      await pool.query(`INSERT INTO reader_comment_events(user_id,body_hash) SELECT $1,'seed-'||g FROM generate_series(1,30) g`, [spammer]);
      await add(s, 'Too many', chapterId, null, null, randomUUID(), 429);
      await pool.query('DELETE FROM reader_comment_events WHERE user_id=$1', [spammer]);
      let last, lastClient;
      for (let i = 0; i < 3; i++) { lastClient = randomUUID(); last = await add(s, 'Aynı spam metni', chapterId, null, null, lastClient); }
      await add(s, 'Aynı spam metni', chapterId, null, null, randomUUID(), 429);
      assert.equal((await add(s, 'Aynı spam metni', chapterId, null, null, lastClient)).id, last.id);
      await api(`/writer-comments/${last.id}`, s, 'DELETE');
      await add(s, 'Aynı spam metni', chapterId, null, null, randomUUID(), 429);
      console.log(`PASS ${checks} chapter/paragraph/highlight/applause/rating/report/ownership/notification/archive/spam API checks`);
    }
    }
  } finally { if (!keep) await cleanup(fixture); await pool.end(); }
}
