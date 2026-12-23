import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production') {
  throw new Error('Synthetic development verification only; production is not supported');
}

const base = process.env.API_TEST_BASE_URL ?? 'http://localhost:80/api';

async function api(path, token = null, expected = 200, method = 'GET', data) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.text();
  const result = text ? JSON.parse(text) : null;
  const statuses = Array.isArray(expected) ? expected : [expected];
  assert.ok(statuses.includes(response.status), `${method} ${path}: expected ${statuses.join('/')} got ${response.status}: ${text}`);
  return result;
}

test('live API and dev DB record exactly one app quote-card event on publish and keep counts unchanged on retries or failures', async () => {
  const key = randomUUID().replaceAll('-', '');
  const suffix = key.slice(0, 6);
  const writerId = `af_qc_${key}_writer`;
  const webWriterId = `af_qc_${key}_web`;
  const adminId = `af_qc_${key}_admin`;
  const writerEmail = `qc-writer-${key}@example.com`;
  const webWriterEmail = `qc-web-${key}@example.com`;
  const adminEmail = `qc-admin-${key}@example.com`;
  const password = `Synthetic-${randomUUID()}`;
  const bookId = randomUUID();
  const webBookId = randomUUID();
  const chapterId = randomUUID();
  const createdBulletinIds = [];
  const allUsers = [writerId, webWriterId, adminId];
  let seeded = false;

  try {
    const passwordHash = await hashPassword(password);
    seeded = true;

    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2),($3,$4),($5,$6)', [
      writerId, `QcYazar${suffix}`,
      webWriterId, `QcWeb${suffix}`,
      adminId, `QcAdmin${suffix}`,
    ]);
    await pool.query(
      `INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
       VALUES($1,$2,$3,'user',true),($4,$5,$3,'user',true),($6,$7,$3,'admin',true)`,
      [writerId, writerEmail, passwordHash, webWriterId, webWriterEmail, adminId, adminEmail],
    );

    const writerSession = await api('/auth/login', null, 200, 'POST', { email: writerEmail, password });
    const webWriterSession = await api('/auth/login', null, 200, 'POST', { email: webWriterEmail, password });
    const adminSession = await api('/auth/login', null, 200, 'POST', { email: adminEmail, password });
    const writerToken = writerSession.token;
    const webWriterToken = webWriterSession.token;
    const adminToken = adminSession.token;

    const bookDocument = {
      title: 'Sentetik Alıntı Kitabı',
      description: 'Otomatik geliştirme doğrulaması',
      genres: ['Hikaye'],
      ageRating: 'all',
      language: 'Türkçe',
      completion: 'ongoing',
      cover: null,
      chapters: [{
        id: chapterId,
        title: 'Birinci Bölüm',
        html: '<p>Sentetik alıntı kartı doğrulama paragrafı.</p>',
        status: 'published',
      }],
    };
    await pool.query(
      `INSERT INTO authored_books(id,author_id,local_id,title,body,writer_data,published_data,publication,published_at,writer_revision,moderation_hidden)
       VALUES($1,$2,$3,$4,$5,$6::jsonb,$6::jsonb,'published',now(),1,false),
             ($7,$8,$9,$4,$5,$6::jsonb,$6::jsonb,'published',now(),1,false)`,
      [bookId, writerId, randomUUID(), bookDocument.title, 'Sentetik özet', JSON.stringify(bookDocument), webBookId, webWriterId, randomUUID()],
    );

    const baselineReport = await api('/admin/analytics/quote-card-events?days=7', adminToken, 200);
    const countTotalEvents = async () => (await pool.query(
      "SELECT count(*)::int AS n FROM analytics_events WHERE event='quote_card_posted' AND source='app'",
    )).rows[0].n;
    const baselineDbCount = await countTotalEvents();

    // 1. Failed requests (invalid chapter, empty quote) must not create events.
    await api('/bulletins', writerToken, 400, 'POST', {
      clientId: randomUUID(),
      body: '',
      photoIds: [],
      bookId,
      sourcePlatform: 'app',
      quoteCard: { chapterId: randomUUID(), quote: 'Geçersiz bölüm alıntısı.' },
    });
    await api('/bulletins', writerToken, 400, 'POST', {
      clientId: randomUUID(),
      body: '',
      photoIds: [],
      bookId,
      sourcePlatform: 'app',
      quoteCard: { chapterId, quote: '   ' },
    });
    assert.equal(await countTotalEvents(), baselineDbCount, 'failed requests must leave event count unchanged');

    // 2. Publish a synthetic Android quote card and retry with the exact same clientId.
    const appClientId = randomUUID();
    const appPayload = {
      clientId: appClientId,
      body: '',
      photoIds: [],
      bookId,
      sourcePlatform: 'app',
      quoteCard: { chapterId, quote: 'Sentetik alıntı kartı doğrulama paragrafı.' },
    };
    const published = await api('/bulletins', writerToken, 201, 'POST', appPayload);
    createdBulletinIds.push(published.id);
    assert.equal(published.created, true);

    const retry = await api('/bulletins', writerToken, 200, 'POST', appPayload);
    assert.equal(retry.created, false);
    assert.equal(retry.id, published.id);

    const eventsForPost = await pool.query(
      'SELECT event, source, bulletin_id FROM analytics_events WHERE bulletin_id=$1',
      [published.id],
    );
    assert.equal(eventsForPost.rows.length, 1, 'exactly one analytics row must exist for the published bulletin');
    assert.equal(eventsForPost.rows[0].event, 'quote_card_posted');
    assert.equal(eventsForPost.rows[0].source, 'app');
    assert.equal(await countTotalEvents(), baselineDbCount + 1);

    // 3. Editing the bulletin must not add a second event.
    await api(`/bulletins/${published.id}`, writerToken, 200, 'PATCH', {
      clientId: randomUUID(),
      body: 'Düzenlenmiş not',
      photoIds: [],
      bookId,
    });
    assert.equal(await countTotalEvents(), baselineDbCount + 1);

    // 4. Web quote-card publish and plain Android text bulletin must not increment app quote-card totals.
    const webPost = await api('/bulletins', webWriterToken, 201, 'POST', {
      clientId: randomUUID(),
      body: '',
      photoIds: [],
      bookId: webBookId,
      sourcePlatform: 'web',
      quoteCard: { chapterId, quote: 'Web alıntısı sayılmamalı.' },
    });
    createdBulletinIds.push(webPost.id);
    const plainAppPost = await api('/bulletins', webWriterToken, 201, 'POST', {
      clientId: randomUUID(),
      body: 'Alıntı kartı olmayan mobil paylaşım.',
      photoIds: [],
      bookId: null,
      sourcePlatform: 'app',
      quoteCard: null,
    });
    createdBulletinIds.push(plainAppPost.id);
    assert.equal(await countTotalEvents(), baselineDbCount + 1);

    // 5. Admin report reflects the +1 total without exposing content fields.
    const afterReport = await api('/admin/analytics/quote-card-events?days=7', adminToken, 200);
    assert.equal(afterReport.totalPosts, baselineReport.totalPosts + 1);
    assert.deepEqual(Object.keys(afterReport).sort(), ['daily', 'days', 'from', 'through', 'totalPosts']);
  } finally {
    if (seeded) {
      if (createdBulletinIds.length) {
        await pool.query('DELETE FROM analytics_events WHERE bulletin_id=ANY($1::uuid[])', [createdBulletinIds]);
      }
      await pool.query('DELETE FROM bulletins WHERE author_id=ANY($1::text[])', [allUsers]);
      await pool.query('DELETE FROM authored_books WHERE id=ANY($1::uuid[]) OR author_id=ANY($2::text[])', [[bookId, webBookId], allUsers]);
      await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [allUsers]);
      await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [allUsers]);
      await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [allUsers]);
    }
    await pool.end();
  }
});
