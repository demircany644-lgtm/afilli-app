import assert from 'node:assert/strict';
import { pool } from '@workspace/db';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic development sessions only');
}

const userId = process.argv[2];
assert.ok(userId && userId.startsWith('af_term_'), 'A synthetic moderation user id is required.');
try {
  const result = await pool.query(`SELECT m.muted_until>clock_timestamp() AS active,
      s.violation_count
    FROM community_chat_mutes m
    JOIN community_chat_term_states s ON s.user_id=m.user_id
    WHERE m.user_id=$1 AND m.reason='Yasaklı ifade tekrarı'`, [userId]);
  assert.equal(result.rowCount, 1);
  assert.equal(result.rows[0].active, true);
  assert.equal(result.rows[0].violation_count, 2);
  console.log('PASS automatic mute and strike count remain active in a fresh Node process.');
} finally {
  await pool.end();
}
