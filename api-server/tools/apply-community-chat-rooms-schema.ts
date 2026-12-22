import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';
import { assertCommunityChatRoomWarningSchema } from '../src/lib/community-chat-room-expiry';

assertDevelopmentDatabaseTarget('Paid community-room schema setup');

const client = await pool.connect();
try {
  const before = await client.query(`SELECT
    (SELECT count(*)::int FROM community_chat_rooms) AS rooms,
    (SELECT count(*)::int FROM community_chat_room_requests) AS requests,
    (SELECT count(*)::int FROM community_chat_room_notices) AS notices,
    (SELECT count(*)::int FROM community_chat_messages) AS messages`);

  await client.query('BEGIN');
  try {
    const migration = await readFile(new URL('./community-chat-rooms.sql', import.meta.url), 'utf8');
    await client.query(migration);
    await assertCommunityChatRoomWarningSchema(client);
    const verification = await client.query(`SELECT
      to_regclass('community_chat_room_notices') IS NOT NULL
      AND to_regclass('community_chat_room_payment_settings') IS NOT NULL
      AND (SELECT count(*)=2 FROM information_schema.columns
        WHERE table_schema=current_schema() AND table_name='community_chat_rooms'
          AND column_name IN ('reopened_at','expires_at')) AS room_lifecycle,
      (SELECT count(*)=6 FROM information_schema.columns
        WHERE table_schema=current_schema() AND table_name='community_chat_room_requests'
          AND column_name IN ('fee_try','duration_days','receipt_client_id','receipt_content_type','receipt_size','receipt_ready')) AS request_columns,
      (SELECT count(*) FROM pg_constraint
        WHERE conrelid='community_chat_room_requests'::regclass
          AND conname IN ('community_chat_room_request_fee','community_chat_room_request_duration',
            'community_chat_room_request_receipt_size','community_chat_room_request_receipt_ready')) AS request_checks,
      (SELECT count(*) FROM pg_constraint
        WHERE conrelid='community_chat_room_payment_settings'::regclass
          AND conname IN ('community_chat_room_payment_settings_singleton','community_chat_room_payment_settings_fee',
            'community_chat_room_payment_settings_duration','community_chat_room_payment_settings_payment_in_length',
            'community_chat_room_payment_settings_payee_length','community_chat_room_payment_settings_description_length')) AS setting_checks,
      (SELECT count(*) FROM pg_constraint
        WHERE conname IN ('community_chat_room_notices_room_id_community_chat_rooms_id_fk',
          'community_chat_room_notices_recipient_id_community_users_id_fk',
          'community_chat_room_payment_settings_updated_by_community_users')) AS foreign_keys,
      (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=current_schema() AND c.relkind IN ('i','I')
          AND c.relname IN ('community_chat_rooms_expiry','community_chat_room_notices_event',
            'community_chat_room_notices_recipient')) AS indexes,
      (SELECT is_nullable='YES' FROM information_schema.columns
        WHERE table_schema=current_schema() AND table_name='community_chat_room_notices' AND column_name='room_id') AS rejection_notice_room_nullable`);
    const checks = verification.rows[0];
    if (!checks?.room_lifecycle || !checks.request_columns || Number(checks.request_checks) !== 4
      || !checks.setting_checks || Number(checks.foreign_keys) !== 3 || Number(checks.indexes) !== 3
      || !checks.rejection_notice_room_nullable) {
      throw new Error(`Paid community-room schema verification failed: ${JSON.stringify(checks)}`);
    }

    const after = await client.query(`SELECT
      (SELECT count(*)::int FROM community_chat_rooms) AS rooms,
      (SELECT count(*)::int FROM community_chat_room_requests) AS requests,
      (SELECT count(*)::int FROM community_chat_room_notices) AS notices,
      (SELECT count(*)::int FROM community_chat_messages) AS messages`);
    if (JSON.stringify(before.rows[0]) !== JSON.stringify(after.rows[0])) {
      throw new Error(`Paid community-room migration changed existing record counts: before=${JSON.stringify(before.rows[0])}, after=${JSON.stringify(after.rows[0])}`);
    }
    await client.query('COMMIT');
    console.log(`Development CHT schema applied and verified. Existing counts unchanged: ${before.rows[0].rooms} rooms, ${before.rows[0].requests} requests, ${before.rows[0].notices} notices, ${before.rows[0].messages} messages. No rows were deleted.`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
} finally {
  client.release();
  await pool.end();
}
