import assert from 'node:assert/strict';
import test from 'node:test';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { communityChatBannedTerms, communityChatTermStates, communityChatTermViolations } from '../../db/src/schema/community-chat.ts';
import { findCommunityChatBannedTerm, normalizeCommunityChatTerm } from '../src/lib/community-chat-term-matcher.ts';

const forbidden = (term) => ({
  id: `term-${term}`,
  term,
  normalized_term: normalizeCommunityChatTerm(term),
});

test('Turkish case folding and diacritic-insensitive matching block terms', () => {
  const term = forbidden('kötü söz');
  for (const body of ['KÖTÜ SÖZ', 'Kotu Soz', 'KÖTÜ---SÖZ']) {
    assert.equal(findCommunityChatBannedTerm(body, [term])?.id, term.id);
  }
});

test('limited substitutions, lookalikes, and punctuation obfuscation are normalized', () => {
  const term = forbidden('kötü');
  for (const body of ['k0tü', 'кötü', 'k.ö.t.ü', 'KÖTÜ!']) {
    assert.equal(findCommunityChatBannedTerm(body, [term])?.id, term.id);
  }
});

test('safe boundaries avoid blocking a banned term embedded in a larger word', () => {
  const term = forbidden('kötü');
  assert.equal(findCommunityChatBannedTerm('önkötüson', [term]), null);
  assert.equal(findCommunityChatBannedTerm('çok iyi', [term]), null);
});

test('normalization limits reject punctuation-only and oversized-equivalent terms', () => {
  assert.ok(normalizeCommunityChatTerm('.*').length < 2);
  assert.ok(normalizeCommunityChatTerm('a'.repeat(81)).length > 80);
  assert.equal(normalizeCommunityChatTerm('İĞRENÇ'), 'igrenc');
});

test('durable tables enforce idempotent violation identity and bounded strike state', () => {
  const terms = getTableConfig(communityChatBannedTerms);
  const states = getTableConfig(communityChatTermStates);
  const violations = getTableConfig(communityChatTermViolations);
  assert.ok(terms.indexes.some(index => index.config.name === 'community_chat_banned_terms_normalized' && index.config.unique));
  assert.equal(states.columns.find(column => column.name === 'violation_count')?.default, 0);
  assert.ok(states.checks.some(check => check.name === 'community_chat_term_states_count'));
  assert.ok(violations.indexes.some(index => index.config.name === 'community_chat_term_violations_user_client' && index.config.unique));
  assert.ok(violations.columns.some(column => column.name === 'matched_term'));
  assert.ok(violations.checks.some(check => check.name === 'community_chat_term_violations_number'));
});
