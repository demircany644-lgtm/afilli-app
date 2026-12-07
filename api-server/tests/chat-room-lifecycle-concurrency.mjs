import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { changeChatRoomLifecycle } from '../src/lib/chat-room-lifecycle.ts';
import { assertDevelopmentDatabaseTarget } from '../tools/development-db-guard.ts';

assertDevelopmentDatabaseTarget('Synthetic room lifecycle concurrency checks');
assert.ok(process.env.REPLIT_DEV_DOMAIN);
const prefix = `roomrace_${randomUUID().replaceAll('-', '')}`, users = [], rooms = [], ids = {}, tokens = {};
const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
let checks = 0, requests = 0, contendedPairs = 0;
const eq = (a,b,label) => { assert.deepEqual(a,b,label); checks++; };
const ok = (v,label) => { assert.ok(v,label); checks++; };
async function api(id, name, action, clientId, path = 'workspace', status = 200, reason) {
  const url = path === 'workspace' ? `/community-chat/rooms/${id}/workspace` : `/admin/community-chat/rooms/${id}/${action}`;
  const response = await fetch(base+url, { method:'POST', signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json','X-Afilli-Client':'native',Authorization:`Bearer ${tokens[name]}`},
    body:JSON.stringify({ ...(path === 'workspace' ? {action} : {}),clientId,...(reason ? {reason} : {}) }) });
  requests++;
  const result = await response.json();
  eq(response.status,status,`${path} ${action}: ${result?.error ?? 'unexpected status'}`);
  return result;
}
async function makeRoom(closed = false) {
  const id = randomUUID();
  await pool.query(`INSERT INTO community_chat_rooms(id,owner_id,title,closed_at,expires_at)
    VALUES($1,$2,$3,CASE WHEN $4 THEN now() ELSE NULL END,now()+interval '30 days')`,
  [id,ids.owner,`Concurrency test ${id.slice(0,8)}`,closed]);
  rooms.push(id);
  await pool.query(`INSERT INTO community_chat_messages(room_id,sender_id,client_id,payload_hash,body)
    VALUES($1,$2,$3,$4,'Synthetic message retained across competing operations')`,[id,ids.owner,randomUUID(),randomUUID()]);
  return id;
}
async function state(id) {
  return {
    room:(await pool.query('SELECT * FROM community_chat_rooms WHERE id=$1',[id])).rows[0],
    audit:(await pool.query(`SELECT * FROM admin_audit WHERE target_type='community_chat_room' AND target_id=$1 ORDER BY created_at,id`,[id])).rows,
    notices:(await pool.query('SELECT * FROM community_chat_room_notices WHERE room_id=$1 ORDER BY created_at,id',[id])).rows,
    cache:(await pool.query('SELECT * FROM chat_room_lifecycle_requests WHERE room_id=$1 ORDER BY actor_id,client_id',[id])).rows,
  };
}
async function checkEffects(id, actions, actors) {
  const s = await state(id);
  eq(s.audit.map(a=>a.action),actions.map(a=>`community_chat.room_${a}`),'Exactly one audit per actual transition, in real execution order');
  if (actors) eq(s.audit.map(a=>a.actor_id),actors.map(a=>ids[a]),'Correct administrator won each transition');
  eq(s.notices.map(n=>n.kind),actions.map(a=>a==='reopen'?'room_reopened':'room_closed'),'Exactly one owner notice per actual transition');
  eq(s.notices.map(n=>n.recipient_id),actions.map(()=>ids.owner),'Only the synthetic owner was notified');
  eq(new Set(s.notices.map(n=>n.event_key)).size,actions.length,'Transition event keys are unique');
  for (let i=0;i<actions.length;i++) {
    ok(s.notices[i].event_key.endsWith(s.audit[i].changes.transitionId),'Audit and notice identify the same transition');
    eq(s.audit[i].changes.after.closedAt === null,actions[i]==='reopen','Recorded after-state matches the operation');
  }
  eq((await pool.query('SELECT count(*)::int AS n FROM community_chat_messages WHERE room_id=$1',[id])).rows[0].n,1,'Messages retained');
  return s;
}
async function waiting(pids, count) {
  const end = Date.now()+10000;
  while (Date.now()<end) {
    const result = await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE pid=ANY($1::int[]) AND wait_event_type='Lock'`,[pids]);
    if (result.rows[0].n === count) { checks++; return; }
    await delay(25);
  }
  assert.fail('Competing PostgreSQL sessions never reached the expected real lock wait');
}
async function invoke(db,id,actor,input,rollback = false) {
  await db.query('BEGIN');
  await db.query("SET LOCAL lock_timeout='12s'");
  try {
    const result = await changeChatRoomLifecycle(db,id,ids[actor],input);
    await db.query(rollback ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (e) { await db.query('ROLLBACK'); throw e; }
}
async function race(closed, first, second) {
  const id = await makeRoom(closed), barrier = await pool.connect(), a = await pool.connect(), b = await pool.connect();
  let jobs = [];
  try {
    const pids = [(await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,(await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid];
    await barrier.query('BEGIN');
    await barrier.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`community-chat-room-content:${id}`]);
    jobs.push(invoke(a,id,first.actor,first.input));
    jobs[0].catch(()=>{}); // Keep cleanup in control if a competing worker fails before the barrier opens.
    await waiting([pids[0]],1);
    jobs.push(invoke(b,id,second.actor,second.input));
    jobs[1].catch(()=>{});
    await waiting(pids,2);
    const releaseTime = (await barrier.query('SELECT clock_timestamp() AS at')).rows[0].at;
    await barrier.query('COMMIT');
    // Each worker commits as soon as it finishes; never await both before releasing the winner.
    const result = await Promise.all(jobs);
    contendedPairs++;
    const s = await state(id);
    ok(s.audit.every(row=>row.created_at>=releaseTime),'Audit times reflect execution after the lock wait, not transaction start');
    return {id,result};
  } finally {
    await barrier.query('ROLLBACK');
    await Promise.allSettled(jobs);
    barrier.release(); a.release(); b.release();
  }
}
async function fingerprint() {
  const result = {};
  for (const [table,key,excluded,cast] of [
    ['community_chat_rooms','id',rooms,'uuid'],['community_chat_messages','room_id',rooms,'uuid'],
    ['community_chat_room_notices','recipient_id',users,'text'],['admin_audit','actor_id',users,'text'],
    ['chat_room_lifecycle_requests','actor_id',users,'text'],['community_chat_room_requests','requester_id',users,'text'],
  ]) result[table] = (await pool.query(`SELECT count(*)::int AS n,
    coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0)::text AS hash
    FROM ${table} t WHERE ${key} IS NULL OR NOT(${key}=ANY($1::${cast}[]))`,[excluded])).rows[0];
  return result;
}
try {
  const original = await fingerprint(), password = `Temporary ${randomUUID()}`, hash = await hashPassword(password);
  for (const [name,role] of [['admin','admin'],['upper','superadmin'],['upper2','superadmin'],['owner','user']]) {
    const id = `${prefix}_${name}`, email = `${prefix}-${name}@example.com`;
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)',[id,`${prefix.slice(0,15)}_${name}`]);
    users.push(id); ids[name]=id;
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,role,email_verified) VALUES($1,$2,$3,$4,true)`,[id,email,hash,role]);
    const response = await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-Afilli-Client':'native'},body:JSON.stringify({email,password})});
    requests++; eq(response.status,200,`${name}: real test session login`);
    tokens[name]=(await response.json()).token;
    ok(typeof tokens[name]==='string',`${name}: token received without auth bypass`);
  }
  for (const [closed,action] of [[false,'close'],[true,'reopen']]) {
    const {id} = await race(closed,{actor:'upper',input:{action,clientId:randomUUID()}},{actor:'upper2',input:{action,clientId:randomUUID()}});
    const s = await checkEffects(id,[action],['upper']);
    eq(!!s.room.closed_at,action==='close','Same-direction race has the intended final state');
    eq(s.cache.length,2,'Two distinct accepted requests cache their results, but only one changes state');
  }
  for (const [closed,first,second] of [[false,'close','reopen'],[true,'reopen','close']]) {
    const {id} = await race(closed,{actor:'upper',input:{action:first,clientId:randomUUID()}},{actor:'upper2',input:{action:second,clientId:randomUUID()}});
    const s = await checkEffects(id,[first,second],['upper','upper2']);
    eq(!!s.room.closed_at,second==='close','Opposite commands are serialized; the last executed command determines final state');
  }
  const duplicateId=randomUUID();
  const duplicate=await race(false,{actor:'upper',input:{action:'close',clientId:duplicateId}},{actor:'upper',input:{action:'close',clientId:duplicateId}});
  const duplicateState=await checkEffects(duplicate.id,['close'],['upper']);
  eq(duplicateState.cache.length,1,'Concurrent replay stores one request result');
  eq(duplicate.result[0],duplicate.result[1],'Concurrent replay returns the identical original result');

  const http=await makeRoom();
  await api(http,'admin','close',randomUUID(),'workspace',403);
  await api(http,'admin','close',randomUUID(),'admin',403);
  await Promise.all([api(http,'upper','close',randomUUID()),api(http,'upper2','close',randomUUID(),'admin')]);
  await checkEffects(http,['close']);
  await Promise.all([api(http,'upper','reopen',randomUUID()),api(http,'upper2','reopen',randomUUID(),'admin')]);
  await checkEffects(http,['close','reopen']);
  const legacyWithoutKey=await makeRoom();
  await Promise.all([api(legacyWithoutKey,'upper','close',undefined,'admin'),api(legacyWithoutKey,'upper2','close',undefined)]);
  await checkEffects(legacyWithoutKey,['close']);
  await Promise.all([api(legacyWithoutKey,'upper','reopen',undefined),api(legacyWithoutKey,'upper2','reopen',undefined,'admin')]);
  const fallback=await checkEffects(legacyWithoutKey,['close','reopen']);
  eq(fallback.cache.length,0,'Legacy clients without IDs retain state-based duplicate protection');
  const key=randomUUID(), first=await api(http,'upper','close',key,'admin');
  await api(http,'upper','reopen',randomUUID());
  const beforeReplay=await state(http);
  for (let i=0;i<3;i++) eq(await api(http,'upper','close',key,'admin'),first,'Repeated request replays its original response');
  await api(http,'upper','close',key); // Same operation ID through the other API entry point.
  eq(await state(http),beforeReplay,'Delayed retry cannot undo an intervening opposite operation');
  await api(http,'upper','reopen',key,'admin',409);
  const other=await makeRoom();
  const otherBefore=await state(other);
  await api(other,'upper','close',key,'admin',409);
  eq(await state(other),otherBefore,'Reusing a key for another room cannot change that room');
  const reasonKey=randomUUID();
  await api(other,'upper','close',reasonKey,'admin',200,'First reason');
  const reasonState=await state(other);
  await api(other,'upper','close',reasonKey,'admin',409,'Different reason');
  eq(await state(other),reasonState,'Conflicting reason cannot rewrite an accepted request');

  const noop=await makeRoom(), noopKey=randomUUID();
  await api(noop,'upper','reopen',noopKey,'admin');
  await api(noop,'upper','close',randomUUID());
  const afterClose=await state(noop);
  await api(noop,'upper','reopen',noopKey);
  eq(await state(noop),afterClose,'Replaying an accepted no-op does not become a new opposite transition');
  await api(noop,'admin','reopen',randomUUID(),'workspace',403);
  await api(noop,'admin','reopen',randomUUID(),'admin',403);
  await api(noop,'owner','reopen',randomUUID(),'workspace',403);
  await api(noop,'owner','reopen',randomUUID(),'admin',403);
  await pool.query(`UPDATE afilli_auth_accounts SET role='user' WHERE user_id=$1`,[ids.upper]);
  await api(http,'upper','close',key,'admin',403);
  await api(http,'upper','close',key,'workspace',403);
  await pool.query(`UPDATE afilli_auth_accounts SET role='superadmin' WHERE user_id=$1`,[ids.upper]);
  eq(await state(http),beforeReplay,'Even a cached result cannot bypass revoked superadmin rights');

  const rollbackRoom=await makeRoom(), rollbackKey=randomUUID(), rollbackBefore=await state(rollbackRoom), db=await pool.connect();
  try { await invoke(db,rollbackRoom,'upper',{action:'close',clientId:rollbackKey},true); }
  finally { db.release(); }
  eq(await state(rollbackRoom),rollbackBefore,'Rollback preserves room, audit, notice and request cache atomically');
  await api(rollbackRoom,'upper','close',rollbackKey);
  await checkEffects(rollbackRoom,['close'],['upper']);
  const rapid=await makeRoom();
  for (let i=0;i<4;i++) {
    await api(rapid,'upper','close',randomUUID(),i%2?'admin':'workspace');
    await api(rapid,'upper2','reopen',randomUUID(),i%2?'workspace':'admin');
  }
  await checkEffects(rapid,Array.from({length:8},(_,i)=>i%2?'reopen':'close'));
  eq(await fingerprint(),original,'No pre-existing rooms, messages, notifications, audit records or payment requests changed');
} finally {
  try {
    for (const table of ['chat_room_presence','community_chat_room_notices','community_chat_messages'])
      await pool.query(`DELETE FROM ${table} WHERE room_id=ANY($1::uuid[])`,[rooms]);
    await pool.query('DELETE FROM community_chat_rooms WHERE id=ANY($1::uuid[])',[rooms]);
    await pool.query('DELETE FROM admin_audit WHERE actor_id=ANY($1::text[])',[users]);
    for (const table of ['afilli_auth_codes','afilli_auth_sessions','afilli_auth_accounts'])
      await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::text[])`,[users]);
    await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])',[users]);
    eq((await pool.query('SELECT count(*)::int AS n FROM chat_room_lifecycle_requests WHERE actor_id=ANY($1::text[])',[users])).rows[0].n,0,'Synthetic request cache cleaned');
    eq((await pool.query('SELECT count(*)::int AS n FROM community_users WHERE id=ANY($1::text[])',[users])).rows[0].n,0,'Synthetic accounts cleaned');
  } finally { await pool.end(); }
}
console.log(`Passed ${checks} concurrency checks, ${requests} real HTTP requests and ${contendedPairs} proven PostgreSQL lock-contention pairs. Synthetic fixtures cleaned; no real-device or signed-in browser UI test performed.`);
