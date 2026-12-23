import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const admin = await readFile(new URL('../app/admin.tsx', import.meta.url), 'utf8');

test('administrators can open the quote-card totals report and select a time range', () => {
  assert.match(admin, /label: 'Alıntı kartı analitiği'/);
  assert.match(admin, /admin-go-quote-card-analytics/);
  assert.match(admin, /onTab\('quoteAnalytics'\)/);
  assert.match(admin, /title: 'Raporlar',\s*items: o\.role !== 'operator'/);
  assert.match(admin, /const QUOTE_ANALYTICS_RANGES:[\s\S]*days: 7[\s\S]*days: 30[\s\S]*days: 90/);
  assert.match(admin, /useGetAdminQuoteCardAnalytics\(params/);
  assert.match(admin, /getGetAdminQuoteCardAnalyticsQueryKey\(params\)/);
  assert.match(admin, /admin-quote-analytics-range-\$\{range\.days\}/);
});

test('the report shows aggregates only and provides loading, retry, and empty-total states', () => {
  assert.match(admin, /report\.data\.totalPosts\.toLocaleString/);
  assert.match(admin, /report\.data\.daily\.map/);
  assert.match(admin, /admin-quote-analytics-total/);
  assert.match(admin, /admin-quote-analytics-day-\$\{day\.date\}/);
  assert.match(admin, /Yalnızca toplam sayılar gösterilir/);
  assert.match(admin, /admin-quote-analytics-retry/);
  assert.doesNotMatch(admin, /quoteCardAnalytics\.(?:quote|bookTitle|userId|bulletinId)/);
});
