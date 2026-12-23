import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { GetAdminQuoteCardAnalyticsQueryParams } from '@workspace/api-zod';
import { getAdminQuoteCardAnalytics } from '../src/lib/admin-quote-card-analytics.ts';

test('admin report fills empty UTC days and returns only aggregate Android post totals', async () => {
  let queryText = '';
  let queryValues;
  const database = {
    async query(statement, values) {
      queryText = statement;
      queryValues = values;
      return {
        rows: [
          { date: '2026-12-20', posts: 2, quote: 'private quote', userId: 'private-user' },
          { date: '2026-12-23', posts: 3, quote: 'private quote', userId: 'private-user' },
        ],
      };
    },
  };

  const report = await getAdminQuoteCardAnalytics(
    7,
    database,
    new Date('2026-12-23T19:45:00.000Z'),
  );

  assert.deepEqual(report, {
    days: 7,
    from: '2026-12-17',
    through: '2026-12-23',
    totalPosts: 5,
    daily: [
      { date: '2026-12-17', posts: 0 },
      { date: '2026-12-18', posts: 0 },
      { date: '2026-12-19', posts: 0 },
      { date: '2026-12-20', posts: 2 },
      { date: '2026-12-21', posts: 0 },
      { date: '2026-12-22', posts: 0 },
      { date: '2026-12-23', posts: 3 },
    ],
  });
  assert.deepEqual(queryValues, ['2026-12-17', '2026-12-23', 'quote_card_posted', 'app']);
  assert.match(queryText, /FROM analytics_events/);
  assert.match(queryText, /WHERE event=\$3 AND source=\$4/);
  assert.match(queryText, /count\(\*\)::int AS posts/);
  assert.doesNotMatch(queryText, /bulletin_id|author_id|user_id|quote_card|book_title|body/);
});

test('admin report route is registered and calls the admin gate before reading event totals', async () => {
  const [route, index, adminHelper] = await Promise.all([
    readFile(new URL('../src/routes/admin-analytics.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/routes/index.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/lib/admin.ts', import.meta.url), 'utf8'),
  ]);
  const gate = route.indexOf('await adminActor(req)');
  const query = route.indexOf('getAdminQuoteCardAnalytics(query.days)');
  assert.ok(gate >= 0 && query > gate, 'the request must be authorized before reading analytics');
  assert.match(route, /GetAdminQuoteCardAnalyticsQueryParams/);
  assert.match(route, /typeof rawDays === 'string' \? Number\(rawDays\) : rawDays/);
  assert.match(route, /GetAdminQuoteCardAnalyticsResponse\.parse/);
  assert.match(route, /Cache-Control', 'private, no-store'/);
  assert.match(index, /router\.use\(adminAnalyticsRouter\)/);
  assert.match(adminHelper, /role === 'operator'/);
});

test('report range accepts only 7, 30, or 90 days and defaults to 30', () => {
  assert.equal(GetAdminQuoteCardAnalyticsQueryParams.parse({}).days, 30);
  for (const days of [7, 30, 90]) {
    assert.equal(GetAdminQuoteCardAnalyticsQueryParams.parse({ days }).days, days);
  }
  assert.equal(GetAdminQuoteCardAnalyticsQueryParams.safeParse({ days: 14 }).success, false);
  assert.equal(GetAdminQuoteCardAnalyticsQueryParams.safeParse({ days: Number.NaN }).success, false);
});

test('generated contract limits the range and excludes content or account fields', async () => {
  const spec = await readFile(new URL('../../api-spec/openapi.yaml', import.meta.url), 'utf8');
  const endpoint = spec.slice(
    spec.indexOf('/admin/analytics/quote-card-events:'),
    spec.indexOf('/admin/premium-applications:'),
  );
  const responseSchema = spec.slice(
    spec.indexOf('    AdminQuoteCardAnalyticsDay:'),
    spec.indexOf('    AdminPremiumApplication:'),
  );
  assert.match(endpoint, /enum: \[7, 30, 90\]/);
  assert.match(responseSchema, /required: \[days, from, through, totalPosts, daily\]/);
  assert.doesNotMatch(responseSchema, /^\s+(?:quote|bookTitle|userId|authorId|bulletinId|body)\s*:/im);
});
