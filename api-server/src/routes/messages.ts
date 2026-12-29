import { Router, type IRouter } from 'express';
import { createHash } from 'node:crypto';
import { pool } from '@workspace/db';
import { StartConversationBody, SendConversationMessageBody, SetConversationTypingBody, ReadConversationBody, SetConversationBlockBody, SetConversationMessageReactionBody, SetDirectMessagePeerBlockBody, SetDirectMessagePeerBlockParams, SetDirectMessagePeerBlockResponse, GetDirectMessageBlocksResponse, SetConversationPushMuteBody, SetConversationPushMuteResponse } from '@workspace/api-zod';
import { route, requirePerson, parse, fail, uuid, transaction } from '../lib/community';
import { personId, pageCursor } from '../lib/social';
import { directPhotoObject } from '../lib/bulletin-storage';
import { checkAndRecordProhibitedImage, prohibitedImageFailure } from '../lib/prohibited-images';
import { bookNotifications, readBookNotification } from '../lib/book-notifications';
import { assertDirectContactOpen, assertDirectMessageMediaSender, member, threads, messageData as baseMessageData, sequence, validateGif } from '../lib/direct-messages';
import { attachSharedVideos } from '../lib/direct-message-videos';
import { directEvent, directEventToUser, openDirectEvents } from '../lib/direct-events';
import { assertCanCommunicate } from '../lib/account-restrictions';
import { requireWriterChatPerson } from '../lib/writer-chat-guest-auth';
import { AFILLI_BOT_ID } from '../lib/afilli-bot-identity';
import {
  checkAndRecordUserTextViolation, communityChatModerationFailure,
  getCommunityChatTermViolationReplay, isCommunityChatModerationResult, moderationPayloadHash,
} from '../lib/community-chat-term-moderation';

const router: IRouter = Router();
const messageData = async (ids: string[], viewerId: string) => attachSharedVideos(await baseMessageData(ids, viewerId), viewerId);
router.get('/message-events', route(async (req, res) => {
  const actor = await requirePerson(req);
  await openDirectEvents(req, res, actor.id);
}));
router.get('/conversations', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req); res.json(await threads(actor.id));
}));
router.get('/direct-message-blocks', route(async (req, res) => {
  const actor = await requirePerson(req);
  const blocks = await pool.query(`SELECT b.blocked_id AS "peerId", u.nickname, u.avatar
    FROM direct_message_blocks b
    JOIN community_users u ON u.id=b.blocked_id
    WHERE b.blocker_id=$1
    ORDER BY lower(u.nickname), b.blocked_id`, [actor.id]);
  res.json(GetDirectMessageBlocksResponse.parse(blocks.rows));
}));
router.put('/direct-message-blocks/:peerId', route(async (req, res) => {
  const actor = await requirePerson(req);
  const { peerId: rawPeerId } = parse(SetDirectMessagePeerBlockParams, req.params);
  const peerId = personId(rawPeerId);
  const input = parse(SetDirectMessagePeerBlockBody, req.body);
  if (peerId === actor.id) return fail(400, 'Kendini özel mesajlarda engelleyemezsin.');
  const result = await transaction(async client => {
    if (!(await client.query('SELECT 1 FROM afilli_auth_accounts WHERE user_id=$1 AND NOT disabled', [actor.id])).rowCount) {
      return fail(403, 'Devre dışı hesap bu işlemi yapamaz.');
    }
    if (!(await client.query(`SELECT 1 FROM community_users u JOIN afilli_auth_accounts a ON a.user_id=u.id
      WHERE u.id=$1 AND NOT a.disabled`, [peerId])).rowCount) return fail(404, 'Profil bulunamadı.');
    const pair = (await client.query<{ id: string; user_low: string; user_high: string }>(
      `SELECT id,user_low,user_high FROM conversations
        WHERE user_low=least($1::text,$2::text) AND user_high=greatest($1::text,$2::text) FOR UPDATE`,
      [actor.id, peerId],
    )).rows[0];
    const before = !!(await client.query(
      'SELECT 1 FROM direct_message_blocks WHERE blocker_id=$1 AND blocked_id=$2', [actor.id, peerId],
    )).rowCount;
    if (input.blocked) {
      await client.query(`INSERT INTO direct_message_blocks(blocker_id,blocked_id) VALUES($1,$2)
        ON CONFLICT(blocker_id,blocked_id) DO NOTHING`, [actor.id, peerId]);
    } else {
      await client.query('DELETE FROM direct_message_blocks WHERE blocker_id=$1 AND blocked_id=$2', [actor.id, peerId]);
    }
    if (pair && before !== input.blocked) await directEvent(client, pair, pair.id, 'sync', true);
    const states = (await client.query<{ blockedByMe: boolean; blockedMe: boolean }>(`SELECT
      EXISTS(SELECT 1 FROM direct_message_blocks WHERE blocker_id=$1 AND blocked_id=$2) AS "blockedByMe",
      EXISTS(SELECT 1 FROM direct_message_blocks WHERE blocker_id=$2 AND blocked_id=$1) AS "blockedMe"`,
    [actor.id, peerId])).rows[0];
    return { peerId, ...states };
  });
  res.json(SetDirectMessagePeerBlockResponse.parse(result));
}));
router.post('/conversations', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), input = parse(StartConversationBody, req.body), peer = personId(input.peerId);
  if (peer === actor.id) return fail(400, 'Kendine mesaj gönderemezsin.');
  if (peer === AFILLI_BOT_ID) return fail(410, 'Afilli Bot ile özel sohbet kapalı. Bot yalnızca herkese açık odada karşılar ve yasaklı kelimeleri denetler.', 'AFILLI_BOT_PRIVATE_DISABLED');
  if (!(await pool.query('SELECT 1 FROM community_users u JOIN afilli_auth_accounts a ON a.user_id=u.id WHERE u.id=$1 AND NOT a.disabled', [peer])).rowCount) return fail(404, 'Profil bulunamadı.');
  await assertDirectContactOpen(pool, actor.id, peer);
  const row = (await pool.query<{ id: string }>(`INSERT INTO conversations(user_low,user_high) VALUES(least($1::text,$2::text),greatest($1::text,$2::text))
    ON CONFLICT(user_low,user_high) DO UPDATE SET user_low=excluded.user_low RETURNING id`, [actor.id, peer])).rows[0];
  res.json((await threads(actor.id, row.id))[0]);
}));
router.get('/conversations/:id', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id); await member(id, actor.id);
  res.json((await threads(actor.id, id))[0]);
}));
router.delete('/conversations/:id', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id);
  await transaction(async client => {
    const pair = await member(id, actor.id, client, true, true);
    await client.query(`INSERT INTO conversation_inbox_hides(conversation_id,user_id)
      VALUES($1,$2) ON CONFLICT(conversation_id,user_id) DO NOTHING`, [id, actor.id]);
    await directEvent(client, pair, id, 'sync');
  });
  res.status(204).end();
}));
router.put('/conversations/:id/block', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id);
  const input = parse(SetConversationBlockBody, req.body);
  const result = await transaction(async client => {
    const pair = await member(id, actor.id, client, true, true);
    const peer = pair.user_low === actor.id ? pair.user_high : pair.user_low;
    if (input.blocked) {
      await client.query(`INSERT INTO direct_message_blocks(blocker_id,blocked_id) VALUES($1,$2)
        ON CONFLICT(blocker_id,blocked_id) DO NOTHING`, [actor.id, peer]);
    } else {
      await client.query('DELETE FROM direct_message_blocks WHERE blocker_id=$1 AND blocked_id=$2', [actor.id, peer]);
    }
    await directEvent(client, pair, id, 'sync', true);
    return { peerId: peer, blockedByMe: input.blocked, blockedMe: !!(await client.query(
      'SELECT 1 FROM direct_message_blocks WHERE blocker_id=$1 AND blocked_id=$2', [peer, actor.id],
    )).rowCount };
  });
  res.json(result);
}));
router.put('/conversations/:id/push-mute', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id);
  const input = parse(SetConversationPushMuteBody, req.body);
  await transaction(async client => {
    await member(id, actor.id, client, true);
    if (input.muted) {
      await client.query(`INSERT INTO conversation_push_mutes(conversation_id,user_id)
        VALUES($1,$2) ON CONFLICT(conversation_id,user_id) DO NOTHING`, [id, actor.id]);
    } else {
      await client.query('DELETE FROM conversation_push_mutes WHERE conversation_id=$1 AND user_id=$2', [id, actor.id]);
    }
  });
  res.json(SetConversationPushMuteResponse.parse({ muted: input.muted }));
}));
router.get('/conversations/:id/messages', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id);
  await member(id, actor.id);
  // Capture BEFORE selecting the head, so a concurrent deletion cannot fall
  // between the displayed snapshot and its change-recovery starting point.
  const changeCursor = (await pool.query<{ cursor: string }>(`SELECT coalesce(max(change_sequence),0)::text AS cursor FROM (
    SELECT change_sequence FROM direct_messages WHERE thread_id=$1
    UNION ALL
    SELECT d.change_sequence FROM direct_message_user_deletions d
      JOIN direct_messages m ON m.id=d.message_id WHERE m.thread_id=$1 AND d.user_id=$2
  ) changes`, [id, actor.id])).rows[0].cursor;
  let filter = '', boundary: unknown[] = [];
  if (typeof req.query.cursor === 'string' && req.query.cursor.startsWith('s:')) {
    filter = 'AND sequence<$2::bigint'; boundary = [sequence(req.query.cursor.slice(2))];
  } else if (req.query.cursor) {
    const cursor = pageCursor(req.query.cursor);
    filter = 'AND (created_at,id)<($2::timestamptz,$3::uuid)'; boundary = [cursor.date, cursor.id];
  }
  const rows = (await pool.query<{ id: string; sequence: string }>(`SELECT id,sequence::text FROM direct_messages WHERE thread_id=$1 ${filter}
    ORDER BY direct_messages.sequence DESC LIMIT 31`, [id, ...boundary])).rows;
  const page = rows.slice(0, 30), last = page.at(-1);
  res.json({ items: await messageData(page.map(item => item.id), actor.id), nextCursor: rows.length > 30 && last ? `s:${last.sequence}` : null, changeCursor });
}));
router.get('/conversations/:id/changes', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id), after = sequence(req.query.after);
  await member(id, actor.id);
  const rows = (await pool.query<{ id: string; change_sequence: string }>(`SELECT id,max(change_sequence)::text AS change_sequence FROM (
      SELECT id,change_sequence FROM direct_messages WHERE thread_id=$1 AND change_sequence>$2::bigint
      UNION ALL
      SELECT d.message_id AS id,d.change_sequence FROM direct_message_user_deletions d
        JOIN direct_messages m ON m.id=d.message_id
        WHERE m.thread_id=$1 AND d.user_id=$3 AND d.change_sequence>$2::bigint
      UNION ALL
      SELECT reply.id,d.change_sequence FROM direct_message_user_deletions d
        JOIN direct_messages quoted ON quoted.id=d.message_id
        JOIN direct_messages reply ON reply.thread_id=quoted.thread_id AND reply.reply_to_id=quoted.id
        WHERE quoted.thread_id=$1 AND d.user_id=$3 AND d.change_sequence>$2::bigint
    ) changed GROUP BY id ORDER BY max(change_sequence) LIMIT 101`, [id, after, actor.id])).rows;
  const page = rows.slice(0, 100);
  res.json({ items: await messageData(page.map(row => row.id), actor.id), nextAfter: page.at(-1)?.change_sequence ?? after, hasMore: rows.length > 100 });
}));
router.delete('/conversations/:id/messages/:messageId', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id), messageId = uuid(req.params.messageId);
  await transaction(async client => {
    await member(id, actor.id, client, true);
    const found = (await client.query<{ sender_id: string; deleted_at: Date | null }>(
      `SELECT m.sender_id,m.deleted_at FROM direct_messages m
        WHERE m.id=$1 AND m.thread_id=$2 FOR UPDATE OF m`, [messageId, id])).rows[0];
    if (!found || found.sender_id !== actor.id) return fail(403, 'Yalnızca kendi mesajını silebilirsin.');
    if (found.deleted_at) return;
    const marked = await client.query(`INSERT INTO direct_message_user_deletions(message_id,user_id)
      VALUES($1,$2) ON CONFLICT(message_id,user_id) DO NOTHING RETURNING message_id`, [messageId, actor.id]);
    if (marked.rowCount) await directEventToUser(client, actor.id, id, 'sync');
  });
  res.json((await messageData([messageId], actor.id))[0]);
}));
router.put('/conversations/:id/messages/:messageId/reaction', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id), messageId = uuid(req.params.messageId);
  const input = parse(SetConversationMessageReactionBody, req.body);
  await transaction(async client => {
    const pair = await member(id, actor.id, client, true);
    const peer = pair.user_low === actor.id ? pair.user_high : pair.user_low;
    await assertDirectContactOpen(client, actor.id, peer);
    await assertCanCommunicate(client, actor.id, peer);
    const message = (await client.query<{ deleted_at: Date | null; hidden_from_actor: boolean }>(
      `SELECT m.deleted_at,EXISTS(SELECT 1 FROM direct_message_user_deletions d
        WHERE d.message_id=m.id AND d.user_id=$3) AS hidden_from_actor
        FROM direct_messages m WHERE m.id=$1 AND m.thread_id=$2 FOR UPDATE OF m`, [messageId, id, actor.id])).rows[0];
    if (!message) return fail(404, 'Mesaj bulunamadı.');
    if (message.deleted_at) return fail(409, 'Silinmiş mesaja tepki verilemez.');
    if (message.hidden_from_actor) return fail(409, 'Kendi görünümünden kaldırdığın mesaja tepki veremezsin.');
    const changed = input.emoji
      ? await client.query(`INSERT INTO direct_message_reactions(message_id,user_id,emoji)
          VALUES($1,$2,$3) ON CONFLICT(message_id,user_id) DO UPDATE SET emoji=excluded.emoji
          WHERE direct_message_reactions.emoji IS DISTINCT FROM excluded.emoji RETURNING message_id`, [messageId, actor.id, input.emoji])
      : await client.query('DELETE FROM direct_message_reactions WHERE message_id=$1 AND user_id=$2 RETURNING message_id', [messageId, actor.id]);
    if (changed.rowCount) {
      await client.query(`UPDATE direct_messages SET change_sequence=nextval('direct_message_change_seq') WHERE id=$1`, [messageId]);
      await directEvent(client, pair, id, 'sync');
    }
  });
  res.json((await messageData([messageId], actor.id))[0]);
}));
router.get('/conversations/:id/sync', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id), after = sequence(req.query.after);
  await member(id, actor.id);
  const rows = (await pool.query<{ id: string; sequence: string }>(`SELECT id,sequence::text FROM direct_messages
    WHERE thread_id=$1 AND sequence>$2::bigint ORDER BY direct_messages.sequence LIMIT 101`, [id, after])).rows;
  const page = rows.slice(0, 100);
  const items = (await messageData(page.map(item => item.id), actor.id)).reverse();
  res.json({ items, nextAfter: page.at(-1)?.sequence ?? after, hasMore: rows.length > 100 });
}));
router.post('/conversations/:id/messages', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id), input = parse(SendConversationMessageBody, req.body);
  const body = input.body.trim(), reply = input.replyToId ?? null;
  const sharedVideoId = input.sharedVideoId ? uuid(input.sharedVideoId) : null;
  if (!body && !input.gif && !input.photoId && !input.voiceUploadId && !sharedVideoId) return fail(400, 'Boş mesaj gönderilemez.');
  if ([input.gif, input.photoId, input.voiceUploadId, sharedVideoId].filter(Boolean).length > 1)
    return fail(400, 'Tek gönderimde yalnızca bir medya paylaş.');
  // Afilli's shared GIF library remains available to its administrators, but
  // private messages now accept only recipient-consented KLIPY selections.
  const gif = validateGif(input.gif);
  const payload = [body, reply, input.gif?.provider ?? null, input.gif?.id ?? null, input.gif?.url ?? null];
  if (input.photoId) payload.push(input.photoId); // Preserve legacy text/GIF retry hashes.
  if (input.voiceUploadId) payload.push(input.voiceUploadId);
  if (sharedVideoId) payload.push(sharedVideoId);
  const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const message = await transaction(async client => {
    const pair = await member(id, actor.id, client, true);
    const guestThread = (await client.query<{ guest: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM community_chat_guest_sessions WHERE user_id IN ($1,$2)) AS guest`,
      [pair.user_low, pair.user_high],
    )).rows[0]?.guest ?? false;
    if (guestThread && (input.gif || input.photoId || input.voiceUploadId || sharedVideoId)) {
      return fail(403, 'Misafir sohbetlerinde şimdilik yalnızca metin mesajı gönderilebilir.');
    }
    const previous = (await client.query<{ id: string; body: string; payload_hash: string | null }>(
      'SELECT id,body,payload_hash FROM direct_messages WHERE thread_id=$1 AND sender_id=$2 AND client_id=$3', [id, actor.id, input.clientId])).rows[0];
    if (previous) {
      if (previous.payload_hash ? previous.payload_hash !== hash : previous.body !== body || reply || input.gif || input.voiceUploadId || sharedVideoId) return fail(409, 'Bu gönderim kimliği başka bir mesaja ait. İlk mesaj korunuyor.');
      return previous.id;
    }
    if (input.gif || input.photoId) await assertDirectMessageMediaSender(client, actor.id);
    await assertDirectContactOpen(client, actor.id, pair.user_low === actor.id ? pair.user_high : pair.user_low);
    const moderationPayload = moderationPayloadHash('direct_message', id, body);
    const moderationReplay = await getCommunityChatTermViolationReplay(client, actor.id, input.clientId, moderationPayload);
    if (moderationReplay) return moderationReplay;
    await assertCanCommunicate(client, actor.id, pair.user_low === actor.id ? pair.user_high : pair.user_low);
    if (reply && !(await client.query(`SELECT id FROM direct_messages WHERE id=$1 AND thread_id=$2 AND deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM direct_message_user_deletions WHERE message_id=$1 AND user_id=$3) FOR KEY SHARE`,
    [reply, id, actor.id])).rowCount)
      return fail(422, 'Yanıtlanan mesaj silinmiş. Alıntıyı kaldırarak gönderebilirsin.', 'REPLY_UNAVAILABLE');
    if (input.photoId) {
      const photo = (await client.query(`SELECT id FROM direct_message_uploads WHERE id=$1 AND thread_id=$2 AND owner_id=$3 AND client_id=$4
        AND ready AND attached_at IS NULL AND delete_requested_at IS NULL AND purged_at IS NULL FOR UPDATE`, [input.photoId, id, actor.id, input.clientId])).rows[0];
      if (!photo) return fail(422, 'Fotoğraf hazır değil veya bu gönderime ait değil.', 'PHOTO_UNAVAILABLE');
      const [image] = await directPhotoObject(`${input.photoId}/image`).download();
      const hit = await checkAndRecordProhibitedImage(actor.id, 'private_message', image);
      if (hit) prohibitedImageFailure(hit.id);
      await client.query('UPDATE direct_message_uploads SET attached_at=clock_timestamp() WHERE id=$1', [input.photoId]);
    }
    if (input.voiceUploadId) {
      const voice = (await client.query(`SELECT id FROM direct_message_voice_uploads WHERE id=$1 AND thread_id=$2 AND owner_id=$3 AND client_id=$4
        AND ready AND message_id IS NULL AND attached_at IS NULL AND delete_requested_at IS NULL AND purged_at IS NULL FOR UPDATE`,
      [input.voiceUploadId, id, actor.id, input.clientId])).rows[0];
      if (!voice) return fail(422, 'Ses kaydı hazır değil veya bu gönderime ait değil.', 'VOICE_UNAVAILABLE');
    }
    if (sharedVideoId && !(await client.query(
      `SELECT id FROM videos WHERE id=$1 AND status='published' AND deleted_at IS NULL AND NOT moderation_hidden
        AND coalesce(expires_at,published_at+interval '30 days')>clock_timestamp() FOR KEY SHARE`,
      [sharedVideoId],
    )).rowCount) return fail(422, 'Bu video artık paylaşılamıyor.', 'VIDEO_UNAVAILABLE');
    const recent = (await client.query<{ count: number }>("SELECT count(*)::int AS count FROM direct_messages WHERE sender_id=$1 AND created_at>now()-interval '1 minute'", [actor.id])).rows[0];
    if (recent.count >= 60) return fail(429, 'Çok hızlı mesaj gönderiyorsun. Biraz bekleyip tekrar dene.');
    const storedBody = body || (input.voiceUploadId ? 'Sesli mesaj' : body);
    const moderation = await checkAndRecordUserTextViolation(client, actor.id, input, {
      source: 'direct_message', targetId: id, payloadHash: moderationPayload,
    });
    if (moderation) return moderation;
    const row = (await client.query<{ id: string }>(`INSERT INTO direct_messages(thread_id,sender_id,client_id,body,payload_hash,reply_to_id,has_reply,gif,photo_id,shared_video_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) RETURNING id`, [id, actor.id, input.clientId, storedBody, hash, reply, !!reply, gif ? JSON.stringify(gif) : null, input.photoId ?? null, sharedVideoId])).rows[0];
    if (input.voiceUploadId) {
      const attached = await client.query(`UPDATE direct_message_voice_uploads SET message_id=$2,attached_at=clock_timestamp()
        WHERE id=$1 AND message_id IS NULL`, [input.voiceUploadId, row.id]);
      if (!attached.rowCount) return fail(409, 'Ses kaydı başka bir mesaja eklendi.');
    }
    await client.query('DELETE FROM conversation_inbox_hides WHERE conversation_id=$1', [id]);
    const typing = pair.user_low === actor.id ? 'low_typing_until' : 'high_typing_until';
    await client.query(`UPDATE conversations SET updated_at=clock_timestamp(),${typing}=NULL WHERE id=$1`, [id]);
    await directEvent(client, pair, id, 'message');
    const recipientId = pair.user_low === actor.id ? pair.user_high : pair.user_low;
    await client.query(`INSERT INTO social_notifications(recipient_id,actor_id,kind,event_key,thread_id)
      VALUES($1,$2,'message','message:'||$3::text,$3::uuid)
      ON CONFLICT(recipient_id,event_key) DO UPDATE SET actor_id=excluded.actor_id,
        read=false,created_at=clock_timestamp(),notification_body=NULL`,
    [recipientId, actor.id, id]);
    return row.id;
  });
  if (isCommunityChatModerationResult(message)) return communityChatModerationFailure(message);
  res.status(201).json((await messageData([message], actor.id))[0]);
}));
router.put('/conversations/:id/read', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id), input = parse(ReadConversationBody, req.body ?? {});
  const through = input?.throughSequence ? sequence(input.throughSequence) : null;
  await transaction(async client => {
    const pair = await member(id, actor.id, client, true);
    const result = await client.query(`UPDATE direct_messages SET read_at=clock_timestamp(),change_sequence=nextval('direct_message_change_seq') WHERE thread_id=$1 AND sender_id<>$2 AND read_at IS NULL AND deleted_at IS NULL
      AND ($3::bigint IS NULL OR sequence<=$3::bigint)`, [id, actor.id, through]);
    if (result.rowCount) await directEvent(client, pair, id, 'read');
    await client.query("UPDATE social_notifications SET read=true WHERE thread_id=$1 AND recipient_id=$2 AND kind='message'", [id, actor.id]);
  });
  res.status(204).end();
}));
router.put('/conversations/:id/typing', route(async (req, res) => {
  const actor = await requireWriterChatPerson(req), id = uuid(req.params.id), input = parse(SetConversationTypingBody, req.body);
  await transaction(async client => {
    const pair = await member(id, actor.id, client, true);
    await assertDirectContactOpen(client, actor.id, pair.user_low === actor.id ? pair.user_high : pair.user_low);
    const column = pair.user_low === actor.id ? 'low_typing_until' : 'high_typing_until';
    await client.query(`UPDATE conversations SET ${column}=CASE WHEN $2 THEN now()+interval '6 seconds' ELSE NULL END WHERE id=$1`, [id, input.typing]);
    await directEvent(client, pair, id, 'typing');
  });
  res.status(204).end();
}));
router.get('/social-notifications', route(async (req, res) => {
  const actor = await requirePerson(req); res.json((await bookNotifications(actor.id)).items);
}));
router.patch('/social-notifications/:id', route(async (req, res) => {
  const actor = await requirePerson(req); await readBookNotification(actor.id, uuid(req.params.id)); res.status(204).end();
}));
export default router;
