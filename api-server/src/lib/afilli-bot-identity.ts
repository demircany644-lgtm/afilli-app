import { pool } from '@workspace/db';

export const AFILLI_BOT_ID = 'afilli_system_bot';
export const AFILLI_BOT_MODEL = 'gpt-6.1-sol';
export const AFILLI_BOT_DEFAULT_GREETING = 'Hoş geldin!';

export function afilliBotWelcomeMessage(nickname: string) {
  const safeNickname = nickname.replace(/\s+/g, ' ').trim().slice(0, 80) || 'okur';
  return `Hoş geldin, ${safeNickname}!`;
}

export async function assertAfilliBotSchema() {
  const result = await pool.query<{ missing: string[] }>(`SELECT array_agg(name) FILTER (WHERE to_regclass(name) IS NULL) AS missing
    FROM unnest(ARRAY['ai_bot_settings','ai_bot_requests','ai_bot_private_messages','ai_bot_diagnostics',
      'ai_bot_daily_word_usage']) AS t(name)`);
  if (result.rows[0]?.missing?.length) {
    throw new Error(`Afilli Bot release blocked: apply the current database schema before publishing (${result.rows[0].missing.join(', ')}).`);
  }
  const columns = await pool.query<{ ready: boolean }>(`SELECT
    (SELECT count(*)=5 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='ai_bot_requests'
      AND column_name IN ('owner_id','client_id','scope','payload_hash','status'))
    AND (SELECT count(*)=2 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='ai_bot_requests'
      AND column_name IN ('quota_date','reserved_words'))
    AND (SELECT count(*)=4 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='ai_bot_daily_word_usage'
      AND column_name IN ('owner_id','usage_date','used_words','quota_notice_sent'))
    AND (SELECT count(*)=4 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='ai_bot_private_messages'
      AND column_name IN ('owner_id','request_id','role','content')) AS ready`);
  if (!columns.rows[0]?.ready) throw new Error('Afilli Bot release blocked: its owner-bound history schema is incomplete.');
}

export async function ensureAfilliBotIdentity() {
  const hasLogin = await pool.query('SELECT 1 FROM afilli_auth_accounts WHERE user_id=$1 LIMIT 1', [AFILLI_BOT_ID]);
  if (hasLogin.rowCount) throw new Error('Afilli Bot identity must never have a login account.');
  await pool.query(`INSERT INTO ai_bot_settings(id) VALUES(true) ON CONFLICT(id) DO NOTHING`);
  await pool.query(`INSERT INTO community_users(id,nickname,bio,quote,online_visible,presence_active)
    VALUES($1,$2,'Oda karşılama ve topluluk kuralları botu.','',true,false)
    ON CONFLICT(id) DO UPDATE SET bio=excluded.bio`, [AFILLI_BOT_ID, 'Afilli Bot']);
}
