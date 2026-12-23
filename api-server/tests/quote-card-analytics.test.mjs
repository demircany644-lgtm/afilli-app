import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { recordQuoteCardPostedEvent } from '../src/lib/quote-card-analytics.ts';

function fakeClient() {
  const rows = new Set();
  const queries = [];
  return {
    rows,
    queries,
    async query(statement, values) {
      queries.push({ statement, values });
      const key = `${values[0]}:quote_card_posted`;
      rows.add(key);
      return { rowCount: 1 };
    },
  };
}

test('only a newly created Android quote-card bulletin records one app event', async () => {
  const client = fakeClient();
  const input = {
    bulletinId: '00000000-0000-4000-8000-000000000617',
    created: true,
    sourcePlatform: 'app',
    quoteCard: { chapterId: 'fixture-chapter', quote: 'synthetic quote' },
  };

  assert.equal(await recordQuoteCardPostedEvent(client, input), true);
  assert.equal(await recordQuoteCardPostedEvent(client, input), true);
  assert.equal(client.queries.length, 2, 'event insertion is safe to retry');
  assert.equal(client.rows.size, 1, 'database uniqueness keeps only one event per bulletin');
  assert.match(client.queries[0].statement, /ON CONFLICT \(event,bulletin_id\) DO NOTHING/);
  assert.deepEqual(client.queries[0].values, [input.bulletinId]);
  assert.doesNotMatch(client.queries[0].statement, /synthetic quote|fixture-chapter/);
});

test('retries, web posts, and posts without quote cards do not record events', async () => {
  const client = fakeClient();
  const input = {
    bulletinId: '00000000-0000-4000-8000-000000000617',
    created: true,
    sourcePlatform: 'app',
    quoteCard: { chapterId: 'fixture-chapter', quote: 'synthetic quote' },
  };

  assert.equal(await recordQuoteCardPostedEvent(client, { ...input, created: false }), false);
  assert.equal(await recordQuoteCardPostedEvent(client, { ...input, sourcePlatform: 'web' }), false);
  assert.equal(await recordQuoteCardPostedEvent(client, { ...input, quoteCard: null }), false);
  assert.equal(client.queries.length, 0);
});

test('bulletin POST records the event in the same transaction as a new post', async () => {
  const source = await readFile(new URL('../src/routes/bulletins.ts', import.meta.url), 'utf8');
  assert.match(source, /if \(previous\.rows\[0\]\) return \{ id: previous\.rows\[0\]\.id, created: false \};[\s\S]*?INSERT INTO bulletins/);
  assert.match(source, /await recordQuoteCardPostedEvent\(client,\s*\{\s*bulletinId: id,\s*created: true,\s*sourcePlatform: input\.sourcePlatform,\s*quoteCard,\s*\}\)/);
});

test('analytics event storage deduplicates by bulletin and limits fields to app quote-card events', async () => {
  const schema = await readFile(new URL('../../db/src/schema/analytics-events.ts', import.meta.url), 'utf8');
  assert.match(schema, /uniqueIndex\('analytics_events_event_bulletin'\)\.on\(t\.event, t\.bulletinId\)/);
  assert.match(schema, /t\.event} IN \('quote_card_posted'\)/);
  assert.match(schema, /t\.source} IN \('app'\)/);
  assert.match(schema, /bulletinId: uuid\('bulletin_id'\)\.notNull\(\)/);
});
