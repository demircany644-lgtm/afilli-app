import assert from 'node:assert/strict';
import { test } from 'node:test';
import { directContactOpenSql } from '../src/lib/direct-contact.ts';

test('direct-contact predicates do not shadow the caller table alias', () => {
  const sql = directContactOpenSql('r.reader_id', 'b.owner_id');

  assert.match(sql, /FROM direct_message_blocks AS direct_contact_block/);
  assert.match(sql, /b\.owner_id/);
  assert.doesNotMatch(sql, /FROM direct_message_blocks b\b/);
});
