import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';

if (process.env.NODE_ENV === 'production' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Synthetic development accounts only; production is not supported');
}

const key = randomUUID().replaceAll('-', '');
const suffix = key.slice(0, 6);
const accounts = [
  { id: `af_gov_${key}_root`, nickname: `Root${suffix}`, role: 'superadmin' },
  { id: `af_gov_${key}_admin`, nickname: `Admin${suffix}`, role: 'admin' },
  { id: `af_gov_${key}_op1`, nickname: `Oper${suffix}`, role: 'operator' },
  { id: `af_gov_${key}_op2`, nickname: `Oper2${suffix}`, role: 'operator' },
  { id: `af_gov_${key}_op3`, nickname: `Oper3${suffix}`, role: 'operator' },
  { id: `af_gov_${key}_user`, nickname: `Okur${suffix}`, role: 'user' },
  { id: `af_gov_${key}_peer`, nickname: `Peer${suffix}`, role: 'user' },
  { id: `af_gov_${key}_role`, nickname: `Rol${suffix}`, role: 'user' },
  { id: `af_gov_${key}_vip`, nickname: `Vip${suffix}`, role: 'vip' },
  { id: `af_gov_${key}_master`, nickname: `Mstr${suffix}`, role: 'master' },
];
const password = `Synthetic-${randomUUID()}`;
const email = (index) => `governance-${key}-${index}@example.com`;
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
const tokens = new Map();
const taskIds = [];
const conversationId = randomUUID();
const postId = randomUUID();
const bookId = randomUUID();
const userPostId = randomUUID();
const userBookId = randomUUID();
let checks = 0;
let seeded = false;

async function api(path, token = null, expected = 200, method = 'GET', data) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.text();
  const result = text ? JSON.parse(text) : null;
  assert.equal(response.status, expected, `${method} ${path}: ${text}`);
  checks++;
  return result;
}

const apiTask = (name) => accounts.find((account) => account.role === name);

try {
  const passwordHash = await hashPassword(password);
  seeded = true;
  for (const [index, account] of accounts.entries()) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [account.id, account.nickname]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
      VALUES($1,$2,$3,$4,true)`, [account.id, email(index), passwordHash, account.role]);
  }
  await pool.query(`INSERT INTO community_chat_memberships(
      user_id,tier,plan_name,source,features,starts_at,expires_at)
    VALUES($1,'vip','Synthetic governance membership','admin','[]'::jsonb,
      clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day')`, [accounts[5].id]);
  for (const [index, account] of accounts.entries()) {
    const session = await api('/auth/login', null, 200, 'POST', { email: email(index), password });
    tokens.set(account.id, session.token);
  }
  const root = accounts[0], admin = accounts[1], operator = accounts[2], assignee = accounts[3], unrelatedOperator = accounts[4];
  const user = accounts[5], peer = accounts[6], roleTarget = accounts[7];
  const rootToken = tokens.get(root.id), adminToken = tokens.get(admin.id);
  const operatorToken = tokens.get(operator.id), assigneeToken = tokens.get(assignee.id);
  const unrelatedOperatorToken = tokens.get(unrelatedOperator.id), userToken = tokens.get(user.id);
  const vipToken = tokens.get(accounts[8].id), masterToken = tokens.get(accounts[9].id);

  // Operators get task access only; retired reserve APIs remain superadmin-gated.
  await api('/admin/overview', operatorToken, 200);
  await api('/admin/overview', vipToken, 403);
  await api('/admin/overview', masterToken, 403);
  await api('/admin/overview', userToken, 403);
  const quoteCardAnalytics = await api('/admin/analytics/quote-card-events?days=7', adminToken, 200);
  assert.equal(quoteCardAnalytics.days, 7);
  assert.equal(typeof quoteCardAnalytics.totalPosts, 'number');
  assert.equal(quoteCardAnalytics.daily.length, 7);
  assert.deepEqual(Object.keys(quoteCardAnalytics).sort(), ['daily', 'days', 'from', 'through', 'totalPosts']);
  assert.deepEqual(Object.keys(quoteCardAnalytics.daily[0]).sort(), ['date', 'posts']);
  await api('/admin/analytics/quote-card-events?days=7', operatorToken, 403);
  await api('/admin/analytics/quote-card-events?days=7', userToken, 403);
  await api('/admin/analytics/quote-card-events?days=14', adminToken, 400);
  checks += 7;
  await api('/admin/tasks', userToken, 403);
  await api('/admin/accounts', operatorToken, 403);
  await api('/admin/treasury', operatorToken, 403);
  await api('/admin/treasury', adminToken, 403);
  await api('/admin/treasury/recipients?q=' + encodeURIComponent(root.nickname), adminToken, 403);
  await api('/admin/treasury/adjust', adminToken, 403, 'POST', {
    amount: 1, reason: 'Synthetic unauthorized adjustment', idempotencyKey: randomUUID(),
  });
  const accountsPage = await api('/admin/accounts', adminToken, 200);
  assert.ok(accountsPage.items.some((item) => item.id === user.id), 'admins can use ordinary account administration');
  checks++;
  await api('/admin/account-appeals?offset=0', adminToken, 200);
  await api('/admin/account-appeals?offset=0', operatorToken, 403);
  await api('/admin/prohibited-images', adminToken, 200);
  await api('/admin/prohibited-images', operatorToken, 403);
  checks += 4;
  await api(`/admin/accounts/${roleTarget.id}`, adminToken, 403, 'PATCH', {
    role: 'management', reason: 'Synthetic role boundary',
  });
  await api('/admin/overview', userToken, 403);

  // Every active admin read surface stays server-gated, including routers
  // mounted outside admin.ts. Operators remain limited to their task area.
  const userDeniedAdminReads = [
    '/admin/premium-applications',
    '/admin/retired-store-access',
    '/admin/premium-feature-requests',
    '/admin/account-appeals?offset=0',
    '/admin/bulletins',
    '/admin/bulletin-reports',
    '/admin/bulletin-bans',
    '/admin/book-removals/health',
    '/admin/analytics/quote-card-events?days=7',
    '/admin/reader-reports',
    '/admin/video-reports',
    '/admin/video-publish-access-requests',
    '/admin/community-chat/staff-roles',
    '/admin/community-chat/mutes',
    '/admin/community-chat/moderation',
    '/admin/community-chat/rooms',
    '/admin/community-chat/room-requests',
    '/admin/community-chat/membership-settings',
    '/admin/community-chat/memberships',
    '/admin/community-chat/payment-requests?purpose=profile_product',
    '/admin/ai-bot/settings',
    '/admin/ai-bot/diagnostics',
    '/admin/visual-stories/settings',
    '/admin/visual-story-payments',
    '/admin/visual-story-chapter-requests',
    '/admin/visual-story-events',
    '/admin/visual-stories',
    '/admin/klipy-diagnostics',
    '/admin/book-promotion-settings',
    '/admin/book-promotion-requests',
    '/admin/store-orders',
    '/admin/store-settings',
    '/admin/store-products',
    '/admin/prohibited-image-attempts',
  ];
  for (const path of userDeniedAdminReads) await api(path, userToken, 403);

  const operatorDeniedAdminReads = [
    '/admin/analytics/quote-card-events?days=7',
    '/admin/account-appeals?offset=0',
    '/admin/video-reports',
    '/admin/community-chat/moderation',
    '/admin/community-chat/rooms',
    '/admin/community-chat/membership-settings',
    '/admin/ai-bot/settings',
    '/admin/visual-stories',
    '/admin/store-orders',
  ];
  for (const path of operatorDeniedAdminReads) await api(path, operatorToken, 403);

  // Retired financial endpoints reveal no retirement status to non-superadmins.
  const retiredFinancialRoutes = [
    '/admin/treasury',
    '/admin/treasury/recipients?q=synthetic',
    '/admin/treasury/adjust',
    '/admin/wallet-coin-requests',
    '/admin/wallets',
    '/admin/coin-premium-purchases',
    '/admin/wallet-transfers',
  ];
  for (const path of retiredFinancialRoutes) {
    await api(path, userToken, 403);
    await api(path, operatorToken, 403);
    await api(path, adminToken, 403);
    await api(path, rootToken, 410);
  }

  // Superadmin-only role assignment remains auditable and accepts the operator role.
  const changedRole = await api(`/admin/accounts/${roleTarget.id}`, rootToken, 200, 'PATCH', {
    role: 'operator', reason: 'Synthetic operator assignment',
  });
  assert.equal(changedRole.role, 'operator');
  assert.equal((await pool.query('SELECT role FROM afilli_auth_accounts WHERE user_id=$1', [roleTarget.id])).rows[0].role, 'operator');
  checks++;

  // Operators create and update assigned tasks, but cannot see another operator's tasks.
  const assignees = await api(`/admin/tasks/assignees?q=${encodeURIComponent(assignee.nickname)}`, operatorToken, 200);
  assert.ok(assignees.items.some((item) => item.id === assignee.id && item.role === 'operator'));
  checks++;
  const task = await api('/admin/tasks', operatorToken, 201, 'POST', {
    title: `Synthetic görev ${suffix}`, description: 'Sentetik regresyon kontrolü', assignedTo: assignee.id,
  });
  taskIds.push(task.id);
  assert.equal(task.status, 'pending');
  assert.equal((await api('/admin/tasks', operatorToken, 200)).items.some((item) => item.id === task.id), true);
  assert.equal((await api('/admin/tasks', assigneeToken, 200)).items.some((item) => item.id === task.id), true);
  assert.equal((await api('/admin/tasks', unrelatedOperatorToken, 200)).items.length, 0);
  assert.ok((await api('/admin/tasks', adminToken, 200)).items.some((item) => item.id === task.id));
  await api(`/admin/tasks/${task.id}`, unrelatedOperatorToken, 403, 'PATCH', { status: 'completed' });
  const inProgress = await api(`/admin/tasks/${task.id}`, operatorToken, 200, 'PATCH', { status: 'in_progress' });
  assert.equal(inProgress.status, 'in_progress');
  const completed = await api(`/admin/tasks/${task.id}`, assigneeToken, 200, 'PATCH', { status: 'completed' });
  assert.equal(completed.status, 'completed');
  assert.ok(completed.completedAt);
  checks += 4;
  await api('/admin/tasks', userToken, 403, 'POST', {
    title: 'Unauthorized task', description: '', assignedTo: assignee.id,
  });

  // Global mute blocks communication only; other authenticated account access remains available.
  const threadUsers = [user.id, peer.id].sort();
  await pool.query('INSERT INTO conversations(id,user_low,user_high) VALUES($1,$2,$3)', [conversationId, ...threadUsers]);
  await pool.query(`INSERT INTO bulletins(id,author_id,client_id,body)
    VALUES($1,$2,$1,'Synthetic moderation target')`, [postId, admin.id]);
  await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,publication)
    VALUES($1::uuid,$2,$1::text,'Synthetic moderation book','Synthetic','published')`, [bookId, admin.id]);
  await pool.query(`INSERT INTO bulletins(id,author_id,client_id,body)
    VALUES($1,$2,$1,'Synthetic user content retained after ban')`, [userPostId, user.id]);
  await pool.query(`INSERT INTO authored_books(id,author_id,local_id,title,body,publication)
    VALUES($1::uuid,$2,$1::text,'Synthetic user book retained after ban','Synthetic','published')`, [userBookId, user.id]);
  await pool.query(`INSERT INTO direct_message_blocks(blocker_id,blocked_id)
    VALUES($1,$2),($3,$4),($5,$6)`, [user.id, peer.id, root.id, user.id, admin.id, peer.id]);

  await api('/admin/direct-message-blocks', null, 401);
  for (const token of [userToken, vipToken, masterToken, operatorToken]) {
    await api('/admin/direct-message-blocks', token, 403);
  }
  const blockDate = (await pool.query(`SELECT (created_at AT TIME ZONE 'Europe/Istanbul')::date::text AS day
    FROM direct_message_blocks WHERE blocker_id=$1 AND blocked_id=$2`, [user.id, peer.id])).rows[0].day;
  const filteredBlocks = await api(`/admin/direct-message-blocks?q=${encodeURIComponent(user.nickname)}&fromDate=${blockDate}&toDate=${blockDate}`,
    adminToken);
  assert.equal(filteredBlocks.total, 2);
  assert.ok(filteredBlocks.items.some((item) => item.blockerId === user.id
    && item.blockerNickname === user.nickname && item.blockedId === peer.id && item.blockedNickname === peer.nickname));
  const blockByAccount = await api(`/admin/direct-message-blocks?q=${encodeURIComponent(admin.nickname)}&fromDate=${blockDate}&toDate=${blockDate}`,
    adminToken);
  assert.ok(blockByAccount.items.some((item) => item.blockerId === admin.id && item.blockedId === peer.id && item.createdAt));
  await api(`/admin/direct-message-blocks?fromDate=${blockDate}&toDate=2020-01-01`, adminToken, 400);
  await api('/admin/direct-message-blocks?fromDate=2026-02-30', adminToken, 400);
  await api('/admin/direct-message-blocks/lift', adminToken, 403, 'POST', {
    blockerId: root.id, blockedId: user.id, reason: 'Synthetic protected administrator block',
  });
  await api('/admin/direct-message-blocks/lift', operatorToken, 403, 'POST', {
    blockerId: admin.id, blockedId: peer.id, reason: 'Synthetic operator block removal',
  });
  const liftedUserBlock = await api('/admin/direct-message-blocks/lift', adminToken, 200, 'POST', {
    blockerId: user.id, blockedId: peer.id, reason: 'Synthetic administrator block review',
  });
  assert.equal(liftedUserBlock.lifted, true);
  const liftedAdminBlock = await api('/admin/direct-message-blocks/lift', rootToken, 200, 'POST', {
    blockerId: admin.id, blockedId: peer.id, reason: 'Synthetic superadmin block review',
  });
  assert.equal(liftedAdminBlock.lifted, true);
  const blockAudits = await pool.query(`SELECT action,actor_id,target_id,reason,created_at
    FROM admin_audit WHERE target_type='direct_message_block' AND target_id=ANY($1::text[])
      AND actor_id=ANY($2::text[]) ORDER BY created_at`, [
    [`${user.id}->${peer.id}`, `${admin.id}->${peer.id}`], [admin.id, root.id],
  ]);
  assert.equal(blockAudits.rows.length, 2);
  assert.ok(blockAudits.rows.some((row) => row.action === 'direct_message_block.lift'
    && row.actor_id === admin.id && row.reason === 'Synthetic administrator block review' && row.created_at));
  const blockHistory = await api('/admin/history?offset=0', adminToken);
  assert.ok(blockHistory.items.some((item) => item.action === 'direct_message_block.lift'
    && item.actor === admin.nickname && item.reason === 'Synthetic administrator block review'));
  checks += 8;

  const mute = await api(`/admin/accounts/${user.id}/restrictions`, adminToken, 200, 'POST', {
    type: 'mute', reason: 'Synthetic mute regression', expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  });
  assert.ok(mute.mute?.expiresAt);
  await api(`/admin/accounts/${user.id}/restrictions`, adminToken, 409, 'POST', {
    type: 'mute', reason: 'Synthetic duplicate mute', expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  });
  await api(`/admin/accounts/${user.id}/restrictions`, operatorToken, 403, 'POST', {
    type: 'ban', reason: 'Synthetic unauthorized restriction', expiresAt: null,
  });
  await api(`/admin/accounts/${admin.id}/restrictions`, adminToken, 409, 'POST', {
    type: 'mute', reason: 'Synthetic self mute', expiresAt: null,
  });
  await api(`/admin/accounts/${root.id}/restrictions`, adminToken, 403, 'POST', {
    type: 'ban', reason: 'Synthetic peer admin restriction', expiresAt: null,
  });
  const muteState = await api(`/admin/accounts/${user.id}/restrictions`, adminToken, 200);
  assert.ok(muteState.mute && !muteState.ban);
  await api('/community-chat/messages', userToken, 403, 'POST', { clientId: randomUUID(), body: 'Synthetic blocked chat message' });
  await api(`/conversations/${conversationId}/messages`, userToken, 403, 'POST', {
    clientId: randomUUID(), body: 'Synthetic blocked direct message',
  });
  await api(`/bulletins/${postId}/comments`, userToken, 403, 'POST', { body: 'Synthetic blocked comment' });
  await api(`/authored-books/${bookId}/comments`, userToken, 403, 'POST', {
    clientId: randomUUID(), body: 'Synthetic blocked book comment',
  });
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM community_chat_messages WHERE sender_id=$1', [user.id])).rows[0].n, 0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM direct_messages WHERE thread_id=$1 AND sender_id=$2', [conversationId, user.id])).rows[0].n, 0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM bulletin_comments WHERE post_id=$1 AND author_id=$2', [postId, user.id])).rows[0].n, 0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM writer_comments WHERE book_id=$1 AND author_id=$2', [bookId, user.id])).rows[0].n, 0);
  await api('/wallet/me', userToken, 410);
  const liftedMute = await api(`/admin/accounts/${user.id}/restrictions/mute/lift`, adminToken, 200, 'POST', {
    reason: 'Synthetic mute lift regression',
  });
  assert.equal(liftedMute.mute, null);
  checks += 6;

  const permanentMute = await api(`/admin/accounts/${peer.id}/restrictions`, adminToken, 200, 'POST', {
    type: 'mute', reason: 'Synthetic permanent mute', expiresAt: null,
  });
  assert.equal(permanentMute.mute.expiresAt, null);
  await api(`/admin/accounts/${peer.id}/restrictions/mute/lift`, adminToken, 200, 'POST', {
    reason: 'Synthetic permanent mute lift',
  });
  checks++;

  // A temporary ban blocks sessions and all authenticated API calls, then expires by database time.
  const ban = await api(`/admin/accounts/${user.id}/restrictions`, adminToken, 200, 'POST', {
    type: 'ban', reason: 'Synthetic temporary ban', expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  });
  const banId = ban.ban.id;
  const bannedSession = await api('/auth/session', userToken, 200);
  assert.equal(bannedSession.user, null);
  assert.equal(bannedSession.restriction.type, 'ban');
  await api('/admin/overview', userToken, 403);
  const bannedLogin = await api('/auth/login', null, 403, 'POST', { email: email(5), password });
  assert.equal(bannedLogin.code, 'account_banned');
  assert.equal((await pool.query('SELECT disabled FROM afilli_auth_accounts WHERE user_id=$1', [user.id])).rows[0].disabled, false);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM bulletins WHERE id=$1 AND author_id=$2', [userPostId, user.id])).rows[0].n, 1);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM authored_books WHERE id=$1 AND author_id=$2', [userBookId, user.id])).rows[0].n, 1);
  await pool.query(`UPDATE afilli_account_restrictions SET created_at=clock_timestamp()-interval '2 minutes',
      expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1`, [banId]);
  const expiredSession = await api('/auth/session', userToken, 200);
  assert.equal(expiredSession.user.id, user.id);
  assert.equal(expiredSession.restriction, null);
  checks += 4;

  const permanentBan = await api(`/admin/accounts/${peer.id}/restrictions`, adminToken, 200, 'POST', {
    type: 'ban', reason: 'Synthetic permanent ban', expiresAt: null,
  });
  assert.equal(permanentBan.ban.expiresAt, null);
  await api('/auth/login', null, 403, 'POST', { email: email(6), password });
  await api(`/admin/accounts/${peer.id}/restrictions/ban/lift`, adminToken, 200, 'POST', {
    reason: 'Synthetic permanent ban lift',
  });
  checks++;

  const auditRows = await pool.query(
    `SELECT action FROM admin_audit WHERE actor_id=$1 AND changes->>'userId'=ANY($2::text[])`,
    [admin.id, [user.id, peer.id]],
  );
  assert.ok(auditRows.rows.some((row) => row.action === 'account.mute'));
  assert.ok(auditRows.rows.some((row) => row.action === 'account.mute.lift'));
  assert.ok(auditRows.rows.some((row) => row.action === 'account.ban'));
  assert.ok(auditRows.rows.some((row) => row.action === 'account.ban.lift'));
  checks += 4;
  console.log(`PASS ${checks} checks: admin block search/removal and audit history, role boundaries, content preservation, task visibility, and mute/ban enforcement.`);
} finally {
  if (seeded) {
    await pool.query('DELETE FROM community_chat_memberships WHERE user_id=ANY($1::text[]) OR granted_by=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM afilli_admin_tasks WHERE created_by=ANY($1::text[]) OR assigned_to=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM afilli_account_restrictions WHERE user_id=ANY($1::text[]) OR actor_id=ANY($1::text[]) OR ended_by=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[]) OR target_id=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM bulletin_comments WHERE post_id=$1 OR author_id=ANY($2::text[])', [postId, accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM writer_comments WHERE book_id=$1 OR author_id=ANY($2::text[])', [bookId, accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM bulletin_reactions WHERE user_id=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM bulletin_likes WHERE user_id=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM community_chat_messages WHERE sender_id=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM video_comments WHERE author_id=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM conversations WHERE id=$1 OR user_low=ANY($2::text[]) OR user_high=ANY($2::text[])', [conversationId, accounts.map((a) => a.id)]);
     await pool.query('DELETE FROM bulletins WHERE id=ANY($1::uuid[]) OR author_id=ANY($2::text[])', [[postId, userPostId], accounts.map((a) => a.id)]);
     await pool.query('DELETE FROM authored_books WHERE id=ANY($1::uuid[]) OR author_id=ANY($2::text[])', [[bookId, userBookId], accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM afilli_auth_codes WHERE user_id=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [accounts.map((a) => a.id)]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [accounts.map((a) => a.id)]);
  }
  await pool.end();
}
