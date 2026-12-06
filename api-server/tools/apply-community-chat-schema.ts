import { pool } from '@workspace/db';
import {
  ensureCommunityChatGuestSessionsSchema, ensureCommunityChatPreferencesSchema, ensureWriterChatRoom,
} from '../src/lib/community-chat-read';
import { ensureStaffRoleSchema } from '../src/lib/staff-role-schema';
import { assertDevelopmentDatabaseTarget } from './development-db-guard';

assertDevelopmentDatabaseTarget('Community-chat schema setup');

try {
  await ensureStaffRoleSchema();
  await ensureCommunityChatGuestSessionsSchema();
  await ensureCommunityChatPreferencesSchema();
  await ensureWriterChatRoom();
  console.log('Applied additive Afilli chat, palette, and staff-role schema updates.');
} finally {
  await pool.end();
}
