import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { selectCurrentRecommendations } from '../lib/approved-recommendations.ts';

const now = Date.parse('2026-12-06T12:00:00Z');
const valid = { id: 'approved', recommendationExpiresAt: '2026-12-06T12:01:00Z' };
test('old catalog cache without approval deadline is rejected', () => {
  assert.deepEqual(selectCurrentRecommendations([{}], true, now), []);
});
test('expired, exact-boundary and invalid deadlines are rejected', () => {
  const cards = ['2026-12-06T11:59:59Z', '2026-12-06T12:00:00Z', 'invalid'].map(recommendationExpiresAt => ({ recommendationExpiresAt }));
  assert.deepEqual(selectCurrentRecommendations(cards, true, now), []);
});
test('unverified, offline or error state never exposes a previously approved cache', () => {
  assert.deepEqual(selectCurrentRecommendations([valid], false, now), []);
});
test('fresh verified unexpired recommendation is preserved without rewriting its content', () => {
  assert.equal(selectCurrentRecommendations([valid], true, now)[0], valid);
});
test('expiry removes the placement without a successful subsequent HTTP request', () => {
  assert.deepEqual(selectCurrentRecommendations([valid], true, now + 60_000), []);
});

test('home recommendations reuse the horizontal cover shelf without catalog fallback or vertical rows', () => {
  const source = readFileSync(new URL('../app/(tabs)/index.tsx', import.meta.url), 'utf8');
  assert.match(source, /const railItems = sec\.id === 'oneriler' \? promoted : items;/);
  assert.match(source, /<ScrollView horizontal[\s\S]*?testID=\{'home-shelf-' \+ sec\.id\}[\s\S]*?railItems\.map\(\(b\) => <ShelfCover key=\{b\.id\} b=\{b\} w=\{w\} h=\{cover\.height\}/);
  assert.doesNotMatch(source, /promotedList|promotedCard|promotedTitle|promotedAuthor/);
  assert.match(source, /router\.push\('\/recommendations'\)/);
});
