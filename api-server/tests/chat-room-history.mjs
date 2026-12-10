import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pool } from '@workspace/db';
import { GetChatRoomHistoryResponse } from '@workspace/api-zod';
import { getRoomHistory } from '../src/lib/chat-room-history.ts';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic room history checks');
assert.ok(process.env.REPLIT_DEV_DOMAIN, 'Managed development API required');
const tag = randomUUID().replaceAll('-', ''), schema = `roomhistory_${tag}`;
assert.match(schema, /^roomhistory_[a-f0-9]{32}$/);
const db = await pool.connect(), roles = ['admin', 'management', 'superadmin', 'operator', 'vip', 'master', 'user'];
const allowed = roles.slice(0, 3), users = [], rooms = [], audits = [], tokens = {};
const who = role => `synthetic-history-${tag}-${role}`;
let checks = 0, requests = 0, created = false;
const eq = (a, b, label) => { assert.deepEqual(a, b, label); checks++; };
const ok = (v, label) => { assert.ok(v, label); checks++; };
const rejects = async (fn, status) => { await assert.rejects(fn, e => e.status === status); checks++; };
const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const missing = randomUUID(), empty = randomUUID(), ranged = randomUUID();
const state = async () => {
  const result = {};
  for (const table of ['admin_audit', 'community_chat_rooms', 'community_users', 'afilli_auth_accounts',
    'social_notifications', 'community_chat_room_notices', 'community_chat_messages']) {
    result[table] = (await db.query(`SELECT count(*)::int AS n,
      coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0)::text AS fingerprint FROM public.${table} t`)).rows[0];
  }
  return result;
};
const history = (role = 'admin', room = a, cursor, filters = {}) => getRoomHistory(db, room, who(role), { ...filters, cursor });
const api = async (path, role, status = 200, extraHeaders = {}) => {
  const response = await fetch(`https://${process.env.REPLIT_DEV_DOMAIN}/api${path}`, {
    signal: AbortSignal.timeout(15000),
    headers: { 'X-Afilli-Client': 'native', ...(role ? { Authorization: `Bearer ${tokens[role]}` } : {}), ...extraHeaders },
  });
  requests++;
  const result = await response.json();
  eq(response.status, status, `${path}: HTTP ${status}, received ${response.status}`);
  return result;
};
const audit = async (client, room, actor, action, reason, id = randomUUID(), offset = 0, targetType = 'community_chat_room') => {
  await client.query(`INSERT INTO admin_audit(id,actor_id,action,target_type,target_id,reason,changes,created_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'2030-04-05T06:07:08.123000Z'::timestamptz+$8*interval '1 microsecond')`,
  [id, actor, action, targetType, room, reason, { actorName: 'NOT A HISTORICAL NAME', role: 'not-a-snapshot', privateBody: 'never expose' }, offset]);
  return id;
};
let original;
try {
  original = await state();
  await db.query(`CREATE SCHEMA "${schema}"`); created = true;
  await db.query(`SET search_path TO "${schema}",pg_catalog`);
  for (const table of ['afilli_auth_accounts', 'community_chat_rooms', 'admin_audit'])
    await db.query(`CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`);
  eq((await db.query('SELECT current_schemas(false)::text[] AS paths')).rows[0].paths, [schema, 'pg_catalog'],
    'isolated reads have no public table fallback');
  for (const role of roles) await db.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
    VALUES($1,$2,'synthetic-not-a-password',$3,true)`, [who(role), `${role}@example.invalid`, role]);
  for (const id of [a, b, empty, ranged]) await db.query(`INSERT INTO community_chat_rooms(id,title,closed_at,archived_at)
    VALUES($1,'Sentetik arşiv',now(),now())`, [id]);
  const expected = [];
  const actions = ['community_chat.room_close', 'community_chat.room_reopen', 'community_chat.room_archive'];
  for (let i = 1; i <= 47; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    expected.unshift(id);
    await audit(db, i % 2 ? a.toUpperCase() : a, i % 3 ? who('admin') : 'deleted-synthetic-administrator',
      actions[i % 3], i % 2 ? `Kayıtlı açıklama ${i}` : '', id, Math.floor(i / 3));
  }
  await audit(db, b, who('superadmin'), actions[2], 'Başka odanın kaydı');
  await audit(db, a, who('admin'), 'community_chat.clear', 'Kapatma olmayan işlem');
  await audit(db, a, who('admin'), actions[0], 'Başka hedef türü', randomUUID(), 99, 'other_target');
  const dated = [];
  const datedAudit = async (at, action) => {
    const id = await audit(db, ranged, who('admin'), action, 'Tarih sınırı');
    await db.query('UPDATE admin_audit SET created_at=$2::timestamptz WHERE id=$1', [id, at]);
    dated.push({ id, at, action });
  };
  for (const at of ['2030-04-04T20:59:59.999999Z', '2030-04-04T21:00:00.000000Z',
    '2030-04-05T20:59:59.999999Z', '2030-04-05T21:00:00.000000Z',
    '2030-04-06T20:59:59.999999Z', '2030-04-06T21:00:00.000000Z',
    '2028-02-28T21:00:00.000000Z', '2028-02-29T21:00:00.000000Z']) {
    for (const action of actions) await datedAudit(at, action);
  }
  for (let i = 0; i < 75; i++) await datedAudit(`2030-04-05T06:07:08.123${String(i).padStart(3, '0')}Z`, actions[i % 3]);
  dated.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  const baseline = (await db.query('SELECT * FROM admin_audit ORDER BY id')).rows;
  for (const role of roles) {
    if (allowed.includes(role)) eq((await history(role)).items.length, 20, `${role}: history allowed, including archived room`);
    else await rejects(() => history(role), 403);
  }
  const seen = [], cursors = [];
  let cursor;
  do {
    const page = await history('admin', a, cursor);
    GetChatRoomHistoryResponse.parse(page); checks++;
    ok(page.items.length <= 20, 'each page is bounded');
    for (const entry of page.items) {
      eq(Object.keys(entry).sort(), ['action', 'actorId', 'createdAt', 'id', 'reason'], 'only recorded public audit fields are exposed');
      ok(!('actorName' in entry) && !('role' in entry) && !('changes' in entry), 'no inferred identity or private changes leak');
    }
    seen.push(...page.items.map(e => e.id));
    if (page.nextCursor) {
      ok(page.nextCursor.startsWith(`${a}||||2030-04-05T06:07:08.1230`), 'cursor retains PostgreSQL microseconds and room identity');
      cursors.push(page.nextCursor);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  eq(seen, expected, 'all records keep exact time/UUID order across tied times and sub-millisecond page boundaries');
  eq(new Set(seen).size, 47, 'no missing or duplicate history rows');
  const first = await history();
  eq((await history('admin', a.toUpperCase())).items, first.items, 'room UUID case does not hide legacy target IDs');
  eq((await history('admin', b)).items.length, 1, 'another room history is separately scoped');
  eq(await history('admin', empty), { items: [], nextCursor: null }, 'empty history is explicit');
  ok(first.items.some(e => e.actorId === 'deleted-synthetic-administrator'), 'deleted actors remain visible by their recorded identity');
  ok(first.items.some(e => e.reason === null) && first.items.some(e => e.reason?.startsWith('Kayıtlı açıklama')),
    'stored explanations and missing explanations remain distinct');
  for (const invalid of ['', 'not-a-cursor', `${b}||||2030-04-05T06:07:08.123000Z|${expected[0]}`,
    `${a}||||2030-02-31T06:07:08.123000Z|${expected[0]}`, `${a}||||invalid|${expected[0]}`,
    `${a}||||2030-04-05T06:07:08.123000Z|invalid`, 'x'.repeat(257),
    `${a}|2030-04-05T06:07:08.123000Z|${expected[0]}`]) await rejects(() => history('admin', a, invalid), 400);
  const filterCases = [
    {}, ...actions.map(action => ({ action })),
    { startDate: '2030-04-05' }, { endDate: '2030-04-05' },
    { startDate: '2030-04-05', endDate: '2030-04-05' },
    { startDate: '2030-04-06', endDate: '2030-04-06' },
    { startDate: '2028-02-29', endDate: '2028-02-29' },
    { startDate: '2031-01-01' }, { endDate: '2027-12-31' },
    ...actions.map(action => ({ action, startDate: '2030-04-05', endDate: '2030-04-05' })),
  ];
  const dayStart = day => Date.parse(`${day}T00:00:00+03:00`);
  for (const filters of filterCases) {
    const matching = dated.filter(row => (!filters.action || row.action === filters.action)
      && (!filters.startDate || Date.parse(row.at) >= dayStart(filters.startDate))
      && (!filters.endDate || Date.parse(row.at) < dayStart(filters.endDate) + 86400000));
    let next;
    const found = [];
    do {
      const page = await history('admin', ranged, next, filters);
      GetChatRoomHistoryResponse.parse(page); checks++;
      ok(page.items.length <= 20, 'filtered page size remains bounded');
      found.push(...page.items.map(row => row.id));
      next = page.nextCursor ?? undefined;
    } while (next);
    eq(found, matching.map(row => row.id), `filtered pages preserve order without omissions: ${JSON.stringify(filters)}`);
    eq(new Set(found).size, found.length, 'filtered pages contain no duplicates');
  }
  const scopeFilters = { action: actions[0], startDate: '2030-04-05', endDate: '2030-04-05' };
  const scopedPage = await history('admin', ranged, undefined, scopeFilters);
  ok(scopedPage.nextCursor, 'combined filter produces a cursor for multi-page matching data');
  for (const changed of [
    {}, { ...scopeFilters, action: actions[1] }, { ...scopeFilters, action: undefined },
    { ...scopeFilters, startDate: '2030-04-04' }, { ...scopeFilters, startDate: undefined },
    { ...scopeFilters, endDate: '2030-04-06' }, { ...scopeFilters, endDate: undefined },
  ]) await rejects(() => history('admin', ranged, scopedPage.nextCursor, changed), 400);
  await rejects(() => history('admin', a, scopedPage.nextCursor, scopeFilters), 400);
  await rejects(() => history('admin', ranged, first.nextCursor), 400);
  for (const filters of [
    { action: 'community_chat.clear' }, { action: '' }, { action: ['community_chat.room_close'] },
    { startDate: '' }, { startDate: '2030-02-29' }, { endDate: '2030-04-31' },
    { startDate: '2030-4-05' }, { endDate: '2030-04-05T00:00:00Z' }, { startDate: '0000-01-01' },
    { endDate: '2030-13-01' }, { startDate: 'invalid' }, { startDate: ['2030-04-05'] },
    { startDate: '2030-04-06', endDate: '2030-04-05' },
  ]) await rejects(() => history('admin', ranged, undefined, filters), 400);
  await rejects(() => history('admin', missing), 404);
  await rejects(() => history('user', missing), 403);
  await db.query("UPDATE afilli_auth_accounts SET role='user' WHERE user_id=$1", [who('admin')]);
  await rejects(() => history('admin'), 403);
  await db.query("UPDATE afilli_auth_accounts SET role='admin' WHERE user_id=$1", [who('admin')]);
  await db.query('UPDATE afilli_auth_accounts SET disabled=true WHERE user_id=$1', [who('superadmin')]);
  await rejects(() => history('superadmin'), 403);
  await db.query('BEGIN'); await db.query("SET LOCAL TIME ZONE 'America/New_York'");
  eq((await history()).nextCursor, first.nextCursor, 'pagination does not depend on server session timezone');
  eq(await history('admin', ranged, undefined, scopeFilters), scopedPage, 'filtered calendar days do not depend on server timezone');
  await db.query('ROLLBACK');
  eq((await db.query('SELECT * FROM admin_audit ORDER BY id')).rows, baseline, 'history reads never alter existing audit records');
  await db.query('SET search_path TO public');
  await db.query(`DROP SCHEMA "${schema}" CASCADE`); created = false;

  // Read-only API checks: only tracked synthetic accounts and an already
  // archived room are inserted. No publish, room action, message or fan-out API.
  const password = `Temporary-${randomUUID()}`, hash = await hashPassword(password);
  for (const role of roles) {
    const id = who(role), email = `${tag}-${role}@example.invalid`;
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$1)', [id]); users.push(id);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified)
      VALUES($1,$2,$3,$4,true)`, [id, email, hash, role]);
    const response = await fetch(`https://${process.env.REPLIT_DEV_DOMAIN}/api/auth/login`, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native' },
      body: JSON.stringify({ email, password }),
    });
    requests++;
    eq(response.status, 200, `${role}: genuine synthetic native sign-in`);
    tokens[role] = (await response.json()).token;
    ok(typeof tokens[role] === 'string' && tokens[role].length > 20, `${role}: authenticated session issued`);
  }
  const room = randomUUID();
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,closed_at,archived_at)
    VALUES($1,$2,$3,now(),now())`, [room, who('operator'), `Sentetik history ${tag.slice(0, 8)}`]); rooms.push(room);
  const record = await audit(pool, room, who('management'), actions[2], 'Kayıtlı arşiv açıklaması'); audits.push(record);
  for (const role of roles) {
    const result = await api(`/community-chat/rooms/${room}/history`, role, allowed.includes(role) ? 200 : 403);
    if (allowed.includes(role)) {
      eq(result.items.map(e => e.id), [record], `${role}: archived room audit is visible`);
      eq(result.items[0].actorId, who('management'), 'API preserves the recorded actor, not requesting administrator');
      eq(result.items[0].reason, 'Kayıtlı arşiv açıklaması', 'API returns the saved explanation');
      const filtered = await api(`/community-chat/rooms/${room}/history?action=${actions[2]}&startDate=2030-04-05&endDate=2030-04-05`, role);
      eq(filtered.items.map(e => e.id), [record], `${role}: archived room remains readable with combined filters`);
      eq((await api(`/community-chat/rooms/${room}/history?action=${actions[0]}`, role)).items, [], 'API action filter excludes non-matching records');
    }
    const workspaceStatus = role === 'superadmin' ? 200 : 410;
    const workspace = await api(`/community-chat/rooms/${room}/workspace`, role, workspaceStatus);
    if (role === 'superadmin') eq(workspace.isAdmin, true, 'Superadmin can inspect archived room workspace');
    else eq(workspace.error, 'Bu oda arşivlendi.', `${role}: archived rooms are unavailable in the workspace`);
  }
  await api(`/community-chat/rooms/${room}/history`, null, 401);
  await api(`/community-chat/rooms/${room}/history?role=superadmin&actorId=${who('superadmin')}`, 'operator', 403);
  await api(`/community-chat/rooms/${room}/history`, 'operator', 401, { 'X-Afilli-Actor': who('superadmin') });
  await api(`/community-chat/rooms/${room}/history?cursor=invalid`, 'admin', 400);
  for (const query of ['action=invalid', 'action=community_chat.clear', 'startDate=2030-02-29', 'endDate=2030-04-31',
    'startDate=2030-04-06&endDate=2030-04-05', 'startDate=', 'endDate=0000-01-01',
    'action=community_chat.room_close&action=community_chat.room_reopen', 'startDate=2030-04-05&startDate=2030-04-06']) {
    await api(`/community-chat/rooms/${room}/history?${query}`, 'admin', 400);
  }
  for (const role of roles.filter(role => !allowed.includes(role)))
    await api(`/community-chat/rooms/${room}/history?action=${actions[2]}&startDate=2030-04-05`, role, 403);
  for (let i = 0; i < 25; i++) audits.push(await audit(pool, room, who('admin'), actions[0], 'Sentetik sayfa', randomUUID(), i));
  const scopeQuery = `action=${actions[0]}&startDate=2030-04-05&endDate=2030-04-05`;
  const apiFirst = await api(`/community-chat/rooms/${room}/history?${scopeQuery}`, 'admin');
  eq(apiFirst.items.length, 20, 'combined API filters return first 20 records');
  const apiNext = await api(`/community-chat/rooms/${room}/history?${scopeQuery}&cursor=${encodeURIComponent(apiFirst.nextCursor)}`, 'admin');
  eq(apiNext.items.length, 5, 'combined API filters retain remaining records');
  eq(new Set([...apiFirst.items, ...apiNext.items].map(row => row.id)).size, 25, 'API pages have no duplicates');
  eq(apiNext.nextCursor, null, 'filtered API history terminates at last page');
  const simultaneous = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    api(`/community-chat/rooms/${room}/history?${scopeQuery}`, allowed[index % allowed.length])));
  for (const page of simultaneous)
    eq(page.items.map(row => row.id), apiFirst.items.map(row => row.id),
      'simultaneous authorized requests return identical ordered history');
  for (const query of ['', `action=${actions[1]}&startDate=2030-04-05&endDate=2030-04-05`,
    `action=${actions[0]}&startDate=2030-04-04&endDate=2030-04-05`,
    `action=${actions[0]}&startDate=2030-04-05&endDate=2030-04-06`])
    await api(`/community-chat/rooms/${room}/history?${query}&cursor=${encodeURIComponent(apiFirst.nextCursor)}`, 'admin', 400);
  const otherRoom = randomUUID();
  await pool.query(`INSERT INTO community_chat_rooms(id,title,closed_at,archived_at)
    VALUES($1,'Sentetik cursor kapsamı',now(),now())`, [otherRoom]); rooms.push(otherRoom);
  const longActorId = `synthetic-history-${tag}-${'administrator-'.repeat(8)}`;
  audits.push(await audit(pool, otherRoom, longActorId, actions[0], '', randomUUID(), 500));
  const longActorPage = await api(`/community-chat/rooms/${otherRoom}/history`, 'admin');
  eq(longActorPage.items[0]?.actorId, longActorId, 'long recorded administrator identities are returned without truncation');
  await api(`/community-chat/rooms/${otherRoom}/history?${scopeQuery}&cursor=${encodeURIComponent(apiFirst.nextCursor)}`, 'admin', 400);
  await api(`/community-chat/rooms/${missing}/history`, 'admin', 404);
  await pool.query("UPDATE afilli_auth_accounts SET role='user' WHERE user_id=$1", [who('admin')]);
  await api(`/community-chat/rooms/${room}/history`, 'admin', 403);
  const [workspaceUi, historyUi] = await Promise.all([
    readFile(new URL('../../components/ChatRoomWorkspace.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../components/ChatRoomHistory.tsx', import.meta.url), 'utf8'),
  ]);
  const choicesDefinition = historyUi.match(/const choices:.*?= \[([\s\S]*?)\n\];/);
  const choiceLabels = choicesDefinition
    ? [...choicesDefinition[1].matchAll(/label: '([^']+)'/g)].map(([, label]) => label)
    : [];
  const choicesGroup = historyUi.match(
    /<View style=\{styles\.choices\} accessibilityRole="radiogroup" accessibilityLabel="İşlem türü filtresi">([\s\S]*?)<\/View>/,
  );
  ok(choicesGroup && /choices\.map\(choice => \{[\s\S]*accessibilityRole="radio"[\s\S]*accessibilityLabel=\{choice\.label\}[\s\S]*accessibilityState=\{\{ checked: selected, selected \}\} aria-checked=\{selected\}/.test(choicesGroup[1]),
    'operation filters expose a named radio group and selected radio states');
  eq(choiceLabels, ['Tümü', 'Kapatma', 'Yeniden açma', 'Arşivleme'],
    'radio options retain their visual and focus traversal order');
  ok(/choices: \{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 \}/.test(historyUi),
    'radio options keep their row-first visual layout');
  for (const condition of [
    /data\?\.isAdmin && !workspace\.isError[\s\S]*<ChatRoomHistory key=\{`\$\{owner\}:\$\{roomId\}`\}/.test(workspaceUi),
    /scoped\(getGetChatRoomHistoryQueryKey\(roomId, filters\), owner\), revision/.test(historyUi),
    /initialPageParam: undefined/.test(historyUi) && /gcTime: 0/.test(historyUi),
    /setApplied\(previous => \(\{ filters, revision: previous\.revision \+ 1 \}\)\)/.test(historyUi),
    /key=\{`\$\{owner\}:\$\{roomId\}:\$\{applied\.revision\}`\}/.test(historyUi),
    /\{ \.\.\.filters, cursor: pageParam \}/.test(historyUi),
    /history-apply-filters/.test(historyUi) && /history-clear-filters/.test(historyUi),
    /const entries = history\.isError \? \[\]/.test(historyUi),
    /getNextPageParam: page => page\.nextCursor \?\? undefined/.test(historyUi),
    /actorRequest\(owner\), signal/.test(historyUi),
    /Geçmişi yenile/.test(historyUi) && /Önceki işlemleri yükle/.test(historyUi),
    /const refresh = async \(\) => \{[\s\S]*await history\.refetch\(\)[\s\S]*setRefreshPending\(false\)/.test(historyUi),
    /refreshPending \|\| history\.isFetchingNextPage[\s\S]*history\.isFetchingNextPage \? 'Önceki işlemler yükleniyor\.' : 'Yönetim geçmişi yenileniyor\.'/.
      test(historyUi),
    /testID="history-result-count"[^>]*accessibilityLiveRegion="polite"[\s\S]*Gösterilen kayıt sayısı: \{entries\.length\}/.
      test(historyUi),
    /accessibilityLabel=\{history\.isFetchingNextPage \? 'Önceki işlemler yükleniyor' : 'Yönetim geçmişi güncelleniyor'\}/.
      test(historyUi),
    /accessibilityRole="text" accessibilityLabel=\{`Kayıtlı yönetici kimliği: \$\{entry\.actorId \|\| 'Kaydedilmemiş'\}`\}[\s\S]*selectable textBreakStrategy="simple"/.test(historyUi),
    /allowFontScaling accessibilityLiveRegion="polite"/.test(historyUi),
    /cache\.cancelQueries\(\{ predicate: matchesHistory \}\)[\s\S]*cache\.removeQueries\(\{ predicate: matchesHistory \}\)/.test(workspaceUi),
    /workspace\.isFetching[\s\S]*Yönetim yetkisi doğrulanıyor[\s\S]*<ChatRoomHistory key=/.test(workspaceUi),
  ]) ok(condition, 'UI guards, account scope, error handling and pagination are wired');
} finally {
  await db.query('ROLLBACK').catch(() => {});
  await db.query('SET search_path TO public');
  if (created) await db.query(`DROP SCHEMA "${schema}" CASCADE`);
  await pool.query('DELETE FROM admin_audit WHERE id=ANY($1::uuid[])', [audits]);
  await pool.query('DELETE FROM community_chat_rooms WHERE id=ANY($1::uuid[])', [rooms]);
  for (const table of ['afilli_auth_codes', 'afilli_auth_sessions', 'afilli_auth_accounts'])
    await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::text[])`, [users]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [users]);
  if (original) eq(await state(), original, 'real audit, account, room, message and notification records remain unchanged');
  db.release();
  await pool.end();
}
console.log(`PASS: ${checks} room-history checks; ${requests} real HTTP requests. Synthetic fixtures cleaned; signed-in browser and physical-device UI not tested.`);
