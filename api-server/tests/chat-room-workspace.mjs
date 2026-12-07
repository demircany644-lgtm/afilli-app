import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { communityChatObject } from '../src/lib/bulletin-storage.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';
assertDevelopmentDatabaseTarget('Synthetic room workspace integration checks');
const prefix = `roomtest_${randomUUID().replaceAll('-', '')}`, password = `Test ${randomUUID()}`;
const users = [], rooms = [], uploads = [], streams = [], globalConversations = [];
const tokens = {}, ids = {}, base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
let checks = 0;
const eq = (a,b,label) => { assert.deepEqual(a,b,label); checks++; };
const ok = (a,label) => { assert.ok(a,label); checks++; };
async function api(path, token, method = 'GET', data, status = 200) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Afilli-Client': 'native',
    ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: data === undefined ? undefined : JSON.stringify(data) });
  const text = await res.text(), result = text ? JSON.parse(text) : null;
  eq(res.status, status, `${method} ${path}: ${result?.error ?? 'Unexpected response status'}`);
  return result;
}
const work = id => `/community-chat/rooms/${id}/workspace`;
const pm = id => `/community-chat/rooms/${id}/private-messages`;
const act = (room, token, data, status = 200) => api(work(room), token, 'POST', data, status);
const settings = room => `/community-chat/settings?roomId=${room}`;
async function until(test, label) {
  const end = Date.now()+12000;
  while (Date.now()<end) { if (await test()) { checks++; return; } await delay(100); }
  assert.fail(label);
}
async function stream(token, roomId) {
  const controller = new AbortController(), events = [];
  const response = await fetch(`${base}/community-chat-events?roomId=${roomId}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream', 'X-Afilli-Client': 'native' }, signal: controller.signal,
  });
  eq(response.status, 200, 'Authenticated room SSE opened');
  const s = { controller, events, done: false, failure: null, task: null };
  streams.push(s);
  s.task = (async () => {
    const reader = response.body.getReader(), decoder = new TextDecoder(); let pending = '';
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        pending += decoder.decode(value, { stream: true }); let boundary;
        while ((boundary = pending.indexOf('\n\n')) !== -1) {
          const frame = pending.slice(0,boundary); pending = pending.slice(boundary+2);
          const data = frame.split('\n').find(line => line.startsWith('data:'));
          if (data) events.push(JSON.parse(data.slice(5).trim()).kind);
        }
      }
    } catch (error) { if (!controller.signal.aborted) s.failure = error; }
    finally { s.done = true; }
  })();
  await until(() => events.includes('ready'), 'SSE ready frame missing');
  return s;
}
async function snapshot() {
  const values = {};
  for (const table of ['community_chat_messages','community_chat_room_requests','authored_books']) {
    values[table] = (await pool.query(`SELECT count(*)::int AS n,
      coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0)::text AS hash FROM ${table} t
      WHERE ${table === 'community_chat_messages' ? 'NOT(room_id=ANY($1::uuid[]))'
        : table === 'authored_books' ? 'NOT(author_id=ANY($1::text[]))' : 'NOT(requester_id=ANY($1::text[]))'}`,
    [table === 'community_chat_messages' ? rooms : users])).rows[0];
  }
  return values;
}
let original;
try {
  const hash = await hashPassword(password);
  for (const [name,role] of [['a','user'],['b','user'],['c','user'],['admin','admin'],['upper','superadmin'],['operator','operator']]) {
    const id = `${prefix}_${name}`, email = `${prefix}-${name}@example.com`;
    ids[name] = id; users.push(id);
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)', [id, `${prefix.slice(0,18)}${name}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified) VALUES($1,$2,$3,$4,true)`, [id,email,hash,role]);
    tokens[name] = (await api('/auth/login', null, 'POST', { email, password })).token;
  }
  for (let i=0;i<3;i++) {
    const id = randomUUID(); rooms.push(id);
    await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,expires_at) VALUES($1,$2,$3,now()+interval '30 days')`,
      [id,ids.a,`${prefix}-${i}`]);
  }
  const [one,two,archive] = rooms;
  original = await snapshot();
  await api(work(one), null, 'GET', undefined, 401);
  for (const name of ['b','operator']) {
    for (const action of ['close','reopen','archive','ban','mute','unban']) {
      await act(one, tokens[name], { action, userId: ids.a, reason: 'Fixture action' }, 403);
    }
  }
  for (const action of ['close','reopen','archive']) {
    await act(one, tokens.admin, { action }, 403);
  }
  await act(one,tokens.a,{ action:'ban',userId:ids.b,reason:'Owner cannot ban' },403);
  await act(one,tokens.admin,{ action:'ban',userId:ids.upper,reason:'Cannot ban superior' },403);
  const a1 = await stream(tokens.a,one), b1 = await stream(tokens.b,one);
  const a2 = await stream(tokens.a,two), b2 = await stream(tokens.b,two), c2 = await stream(tokens.c,two);
  const online = await api(`/community-chat/online?roomId=${one}`,tokens.a);
  eq(online.items.map(u => u.id).sort(), [ids.a,ids.b].sort(), 'Room online list is not global');
  const global = await api('/conversations',tokens.a,'POST',{ peerId:ids.b });
  globalConversations.push(global.id);
  const payload = { peerId:ids.b,clientId:randomUUID(),body:'Only room one' };
  const sent = await api(pm(one),tokens.a,'POST',payload,201);
  const retries = await Promise.all(Array.from({length:6}, () => api(pm(one),tokens.a,'POST',payload,201)));
  ok(retries.every(m => m.id===sent.id),'Concurrent retry preserves one message');
  eq((await pool.query('SELECT count(*)::int AS n FROM chat_room_private_messages WHERE room_id=$1 AND sender_id=$2 AND client_id=$3',
    [one,ids.a,payload.clientId])).rows[0].n,1,'DB retry unique key');
  await assert.rejects(() => pool.query(`INSERT INTO chat_room_private_messages(room_id,sender_id,recipient_id,client_id,body)
    VALUES($1,$2,$3,$4,$5)`, [one,ids.a,ids.b,payload.clientId,payload.body]),
  error => error.code==='23505', 'Database itself rejects a duplicate client id'); checks++;
  await api(pm(one),tokens.a,'POST',{...payload,body:'Conflict'},409);
  await pool.query('INSERT INTO direct_message_blocks(blocker_id,blocked_id) VALUES($1,$2)',[ids.a,ids.b]);
  await api(pm(one),tokens.a,'POST',{peerId:ids.b,clientId:randomUUID(),body:'Blocked pair cannot bypass safety'},403);
  await pool.query('DELETE FROM direct_message_blocks WHERE blocker_id=$1 AND blocked_id=$2',[ids.a,ids.b]);
  eq((await api(`${pm(one)}?peerId=${ids.a}`,tokens.b)).items[0].body,'Only room one','Recipient sees own room message');
  eq((await api(`${pm(two)}?peerId=${ids.a}`,tokens.b)).items.length,0,'Same pair has isolated room history');
  eq((await api(`${pm(one)}?peerId=${ids.b}`,tokens.c)).items.length,0,'Third user cannot read another pair');
  await api(pm(one),tokens.a,'POST',{peerId:ids.c,clientId:randomUUID(),body:'Other room recipient'},403);
  const globalBefore = (await pool.query('SELECT count(*)::int AS n FROM direct_messages WHERE thread_id=$1',[global.id])).rows[0].n;
  await until(() => b1.events.includes('private'),'Private message triggers same-room realtime event');
  ok(!b2.events.includes('private'),'Private event did not reach another room');
  await act(one,tokens.a,{action:'mute',userId:ids.b,reason:'Only this room mute',durationValue:2,durationUnit:'hour'});
  await api('/community-chat/messages',tokens.b,'POST',{roomId:one,clientId:randomUUID(),body:'Muted general'},403);
  await api(pm(one),tokens.b,'POST',{peerId:ids.a,clientId:randomUUID(),body:'Muted private'},403);
  await api(`/community-chat/messages?roomId=${one}`,tokens.b);
  eq((await api(`${pm(one)}?peerId=${ids.a}`,tokens.b)).items.length,1,'Muted member can read private history');
  await api('/community-chat/messages',tokens.b,'POST',{roomId:two,clientId:randomUUID(),body:'Other room remains writable'},201);
  await until(() => a2.events.includes('sync'),'Public message event reaches its own room');
  ok(!a1.events.includes('sync'),'Public message event did not refresh another room');
  await api(pm(two),tokens.b,'POST',{peerId:ids.a,clientId:randomUUID(),body:'Other room private allowed'},201);
  await act(one,tokens.admin,{action:'unmute',userId:ids.b});
  await api(pm(one),tokens.b,'POST',{peerId:ids.a,clientId:randomUUID(),body:'Unmuted private allowed'},201);
  await act(one,tokens.admin,{action:'ban',userId:ids.b,reason:'Room ban fixture',durationValue:1,durationUnit:'minute'});
  await until(() => b1.done && b1.events.includes(`kick:${one}`),'Banned connection must close');
  ok(!a1.done && !a2.done && !b2.done,'Ban isolates one user in one room');
  for (const path of [`/community-chat/messages?roomId=${one}`, settings(one), work(one)]) await api(path,tokens.b,'GET',undefined,403);
  await api(`/community-chat/messages?roomId=${two}`,tokens.b);
  const rejected = await fetch(`${base}/community-chat-events?roomId=${one}`,{headers:{Authorization:`Bearer ${tokens.b}`}});
  eq(rejected.status,403,'Banned user cannot reopen SSE'); await rejected.arrayBuffer();
  await pool.query(`UPDATE chat_room_bans SET expires_at=clock_timestamp()-interval '1 second' WHERE room_id=$1 AND user_id=$2 AND revoked_at IS NULL`,[one,ids.b]);
  await api(`/community-chat/messages?roomId=${one}`,tokens.b);
  const afterExpiry = await stream(tokens.b,one);
  await act(one,tokens.admin,{action:'ban',userId:ids.b,reason:'Permanent room ban fixture'});
  await api(`/community-chat/messages?roomId=${one}`,tokens.b,'GET',undefined,403);
  await act(one,tokens.admin,{action:'unban',userId:ids.b});
  const banHistory = (await api(work(one),tokens.admin)).bans;
  eq(banHistory.length,2,'Prior timed and permanent ban records preserved');
  ok(banHistory.every(b => !b.active),'Unban removes restriction without deleting history');
  eq((await api(work(one),tokens.a)).bans,[],'Ordinary users cannot read admin ban history');
  await api(`/community-chat/messages?roomId=${one}`,tokens.b);
  const back = await stream(tokens.b,one);
  const second = await stream(tokens.b,one);
  back.controller.abort(); await back.task;
  await until(async () => (await api(`/community-chat/online?roomId=${one}`,tokens.a)).items.some(u=>u.id===ids.b),'Second connection preserves online membership');
  second.controller.abort(); await second.task;
  await until(async () => !(await api(`/community-chat/online?roomId=${one}`,tokens.a)).items.some(u=>u.id===ids.b),'Last connection leaving removes room membership');
  ok(!b2.done,'Other-room connection survives leaving one room');
  await api('/admin/community-chat/settings',tokens.b,'PUT',{roomId:one,backgroundColor:'#123456',backgroundUploadId:null},403);
  await api('/admin/community-chat/settings',tokens.admin,'PUT',{roomId:one,backgroundColor:'#123456',backgroundUploadId:null});
  eq((await api(settings(one),tokens.a)).backgroundColor,'#123456','Shared room color persisted');
  ok((await api(settings(two),tokens.a)).backgroundColor!=='#123456','Room color isolation');
  await until(() => a1.events.includes('settings'),'Room theme event delivered');
  ok(!a2.events.includes('settings'),'Theme event is room scoped');
  eq((await api(settings(one),tokens.c)).backgroundColor,'#123456','Fresh joiner gets persisted room theme');
  const image = await sharp({create:{width:128,height:128,channels:3,background:'#234567'}}).jpeg().toBuffer();
  const upload = await api('/community-chat/uploads',tokens.admin,'POST',{clientId:randomUUID(),kind:'background',contentType:'image/jpeg',size:image.length});
  uploads.push(upload.id);
  const put = await fetch(upload.uploadUrl,{method:'PUT',headers:{'Content-Type':'image/jpeg'},body:image});
  ok(put.ok,'Actual room image uploaded to App Storage');
  await api(`/community-chat/uploads/${upload.id}/complete`,tokens.admin,'POST',{});
  await api('/admin/community-chat/settings',tokens.admin,'PUT',{roomId:one,backgroundColor:'#123456',backgroundUploadId:upload.id});
  eq((await api(settings(two),tokens.a)).backgroundUploadId,null,'Photo does not affect another room');
  eq((await api(settings(one),tokens.c)).backgroundUploadId,upload.id,'New participant receives photo');
  const media = await fetch(base+`/community-chat/media/${upload.id}`,{headers:{Authorization:`Bearer ${tokens.c}`}});
  eq(media.status,200,'Authorized room background served'); ok((await media.arrayBuffer()).byteLength>0,'Background bytes exist');
  const onlyRoom = (await api(work(one),tokens.admin)).conversations;
  ok(onlyRoom.every(c => c.peerId!==ids.c),'Private thread list belongs to caller');
  await act(one,tokens.upper,{action:'close'});
  await until(() => a1.done && a1.events.includes(`room_closed:${one}`),'Closing disconnects room streams');
  ok(!a2.done && !b2.done && !c2.done,'Other room streams stay connected');
  await api(`/community-chat/messages?roomId=${one}`,tokens.a,'GET',undefined,404);
  await api(pm(one),tokens.a,'POST',{peerId:ids.b,clientId:randomUUID(),body:'Closed room private'},404);
  const unavailableMedia = await fetch(base+`/community-chat/media/${upload.id}`,{headers:{Authorization:`Bearer ${tokens.a}`}});
  eq(unavailableMedia.status,404,'Closed room media denies access'); await unavailableMedia.arrayBuffer();
  ok(!(await api('/community-chat/rooms',tokens.a)).rooms.some(r=>r.id===one),'Closed room hidden');
  await act(one,tokens.upper,{action:'reopen'});
  await api(`/community-chat/messages?roomId=${one}`,tokens.a);
  eq((await api(settings(one),tokens.a)).backgroundUploadId,upload.id,'Reopen preserves theme');
  await api('/admin/community-chat/settings',tokens.admin,'PUT',{roomId:one,backgroundColor:'#112233',backgroundUploadId:null});
  eq((await api(settings(one),tokens.a)).backgroundUploadId,null,'Background photo removal persisted');
  await act(one,tokens.admin,{action:'ban',userId:ids.a,reason:'Banned operator cannot retain room powers'});
  await api(`/community-chat/rooms/${one}/mutes`,tokens.a,'GET',undefined,403);
  await api(`/community-chat/rooms/${one}/kicks/${ids.b}`,tokens.a,'POST',{},403);
  await api(`/community-chat/messages?roomId=${two}`,tokens.a);
  await act(one,tokens.admin,{action:'unban',userId:ids.a});
  await api('/admin/community-chat/rooms?includeAll=true',tokens.admin,'GET',undefined,403);
  const adminRooms = await api('/admin/community-chat/rooms?includeAll=true',tokens.upper);
  ok(adminRooms.some(room=>room.id===one),'Superadmin room-management list includes custom rooms');
  await api('/admin/community-chat/rooms?includeAll=true',tokens.operator,'GET',undefined,403);
  await act(archive,tokens.admin,{action:'archive'},403);
  await act(archive,tokens.upper,{action:'archive'});
  await act(archive,tokens.upper,{action:'reopen'},409);
  ok((await pool.query('SELECT archived_at FROM community_chat_rooms WHERE id=$1',[archive])).rows[0].archived_at,'Permanent archive preserves row');
  ok((await api('/admin/community-chat/rooms?includeAll=true',tokens.upper)).some(room=>room.id===archive && room.archivedAt),
    'Archived room history remains reachable in superadmin panel');
  eq((await pool.query('SELECT count(*)::int AS n FROM direct_messages WHERE thread_id=$1',[global.id])).rows[0].n,
    globalBefore,'Existing global private message store untouched');
  eq(await snapshot(),original,'Existing books, requests and public messages preserved');
  ok(streams.every(s => !s.failure),'No unexpected realtime stream errors');
  console.log(`PASS: ${checks} real authenticated API, PostgreSQL, App Storage and multi-room SSE checks. Timed-ban expiry simulated only on synthetic ban timestamp. No native-device UI tests performed.`);
} finally {
  for (const s of streams) s.controller.abort();
  await Promise.all(streams.map(s=>s.task));
  for (const id of uploads) for (const suffix of ['source','image']) await communityChatObject(`${id}/${suffix}`).delete({ignoreNotFound:true});
  await pool.query('UPDATE chat_room_themes SET background_upload_id=NULL WHERE room_id=ANY($1::uuid[])',[rooms]);
  await pool.query('DELETE FROM chat_room_private_messages WHERE room_id=ANY($1::uuid[])',[rooms]);
  await pool.query('DELETE FROM chat_room_presence WHERE room_id=ANY($1::uuid[])',[rooms]);
  await pool.query('DELETE FROM chat_room_bans WHERE room_id=ANY($1::uuid[])',[rooms]);
  await pool.query('DELETE FROM chat_room_themes WHERE room_id=ANY($1::uuid[])',[rooms]);
  await pool.query('DELETE FROM community_chat_room_mutes WHERE room_id=ANY($1::uuid[])',[rooms]);
  await pool.query('DELETE FROM community_chat_room_notices WHERE room_id=ANY($1::uuid[])',[rooms]);
  await pool.query('DELETE FROM community_chat_messages WHERE room_id=ANY($1::uuid[])',[rooms]);
  await pool.query('DELETE FROM community_chat_rooms WHERE id=ANY($1::uuid[])',[rooms]);
  await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[])',[users]);
  await pool.query('DELETE FROM conversations WHERE id=ANY($1::uuid[])',[globalConversations]);
  for (const table of ['afilli_auth_codes','afilli_auth_sessions','afilli_auth_accounts']) {
    await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::text[])`,[users]);
  }
  await pool.query('DELETE FROM community_chat_uploads WHERE id=ANY($1::uuid[])',[uploads]);
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])',[users]);
  await pool.end();
  console.log('Synthetic fixtures and their test files cleaned up; real-user rows were not targeted.');
}
