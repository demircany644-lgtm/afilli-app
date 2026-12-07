import { createHash, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { COMMUNITY_CHAT_SHARED_ROOM_ID, pool, type PoolClient } from '@workspace/db';
import { openai } from '@workspace/integrations-openai-ai-server';
import { fail, transaction } from './community';
import { AFILLI_BOT_ID, AFILLI_BOT_MODEL } from './afilli-bot-identity';
import { notifyCommunityChat } from './community-chat-events';
import { logger } from './logger';

const PRIVATE_LIMIT = 4000;
const PRIVATE_HISTORY_LIMIT = 12;
const GROUP_HISTORY_LIMIT = 10;
const MAX_ASSISTANT_TEXT = 8000;
const BOT_UNAVAILABLE = 'Afilli Bot şu anda yanıt veremiyor. Mesajın kaydedildi; biraz sonra aynı gönderimi yeniden deneyebilirsin.';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export type AfilliBotPromptMessage = { role: 'system' | 'user' | 'assistant'; content: string };
export type AfilliBotUsage = { promptTokens: number; completionTokens: number };
export type AfilliBotModel = (
  messages: AfilliBotPromptMessage[],
  onChunk: (content: string) => void,
  signal?: AbortSignal,
) => Promise<AfilliBotUsage>;

type BotSettings = { nickname: string; avatar: string | null; greeting: string; personality: string };
type StoredMessage = { id: string; role: 'user' | 'assistant'; content: string; createdAt: Date };

export async function getAfilliBotSettings(): Promise<BotSettings> {
  const row = (await pool.query<BotSettings>(`SELECT u.nickname,u.avatar,s.greeting,s.personality
    FROM community_users u CROSS JOIN ai_bot_settings s WHERE u.id=$1 AND s.id=true`, [AFILLI_BOT_ID])).rows[0];
  return row ?? fail(503, 'Afilli Bot profili henüz hazır değil.');
}

function systemPrompt(personality: string, context: 'private' | 'group') {
  return [
    'Sen Afilli Kitabevi uygulamasındaki Afilli Bot adlı yapay zekâ sohbet arkadaşısın.',
    'Kullanıcının yazdığı dilde doğal, anlaşılır ve nazik yanıt ver. Kitap ve hikâye fikirlerinde yaratıcı ol.',
    'Yalnızca bir yapay zekâsın; yönetici, çalışan veya hesaplara erişimi olan biri olduğunu iddia etme.',
    context === 'group'
      ? 'Bu istek ortak sohbet odasından geliyor. Yalnızca bu istekte verilen herkese açık oda bağlamını kullan; hiçbir özel sohbeti veya hesap bilgisini açıklama.'
      : 'Bu özel sohbetin bağlamı yalnızca aynı hesabın bu botla yaptığı önceki mesajlardan oluşur. Başka kullanıcıların verilerine erişimin yoktur.',
    `Yönetici tarafından belirlenen kişilik: ${personality}`,
  ].join('\n');
}

export const completeAfilliBotModel: AfilliBotModel = async (messages, onChunk, signal) => {
  const stream = await openai.chat.completions.create({
    model: AFILLI_BOT_MODEL,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    max_completion_tokens: 8192,
  }, { signal });
  let promptTokens = 0, completionTokens = 0;
  for await (const chunk of stream) {
    const content = chunk.choices[0]?.delta?.content;
    if (content) onChunk(content);
    if (chunk.usage) {
      promptTokens = chunk.usage.prompt_tokens;
      completionTokens = chunk.usage.completion_tokens;
    }
  }
  return { promptTokens, completionTokens };
};

async function diagnostic(
  db: PoolClient, scope: 'private' | 'group', outcome: 'success' | 'error',
  latencyMs: number, usage: AfilliBotUsage = { promptTokens: 0, completionTokens: 0 }, errorCode: string | null = null,
) {
  await db.query(`INSERT INTO ai_bot_diagnostics(scope,outcome,model,prompt_tokens,completion_tokens,latency_ms,error_code)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, [scope, outcome, AFILLI_BOT_MODEL, usage.promptTokens, usage.completionTokens, latencyMs, errorCode]);
}

function sse(res: Response, value: unknown) {
  if (!res.writableEnded) res.write(`data: ${JSON.stringify(value)}\n\n`);
}

function startSse(res: Response) {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
}

function publicFailureCode(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status <= 599) return `provider_${status}`;
  return error instanceof Error ? error.name.slice(0, 60) : 'provider_error';
}

export async function streamPrivateAfilliBotReply(
  ownerId: string,
  clientId: string,
  rawContent: string,
  res: Response,
  model: AfilliBotModel = completeAfilliBotModel,
) {
  const content = rawContent.trim();
  if (!content || content.length > PRIVATE_LIMIT) return fail(400, 'Mesaj 1–4000 karakter arasında olmalı.');
  const payloadHash = hash(content);
  const settings = await getAfilliBotSettings();
  const claim = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ai-bot-private:${ownerId}:${clientId}`]);
    const existing = (await db.query<{ id: string; status: string; payload_hash: string; attempts: number; updated_at: Date }>(
      `SELECT id,status,payload_hash,attempts,updated_at FROM ai_bot_requests
       WHERE owner_id=$1 AND scope='private' AND client_id=$2 FOR UPDATE`, [ownerId, clientId],
    )).rows[0];
    if (existing && existing.payload_hash !== payloadHash) return fail(409, 'Bu gönderim kimliği başka bir mesaja ait.');
    if (existing?.status === 'completed') {
      const answer = (await db.query<{ content: string }>(
        `SELECT content FROM ai_bot_private_messages WHERE request_id=$1 AND role='assistant'`, [existing.id],
      )).rows[0]?.content;
      if (answer) return { kind: 'replay' as const, answer };
      return fail(503, BOT_UNAVAILABLE);
    }
    if (existing?.status === 'pending' && Date.now() - existing.updated_at.getTime() < 120_000) {
      return fail(409, 'Yanıt hâlâ hazırlanıyor. Biraz bekleyip sohbeti yenile.', 'AI_BOT_REQUEST_PENDING');
    }
    if (existing && existing.attempts >= 5) return fail(429, 'Bu mesaj için yeniden deneme sınırına ulaşıldı.');
    if (!existing) {
      const recent = (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM ai_bot_requests
        WHERE owner_id=$1 AND scope='private' AND created_at>now()-interval '1 minute'`, [ownerId])).rows[0].count;
      if (recent >= 12) return fail(429, 'Çok hızlı mesaj gönderiyorsun. Biraz bekleyip yeniden dene.');
      const requestId = randomUUID();
      await db.query(`INSERT INTO ai_bot_requests(id,owner_id,client_id,scope,payload_hash,status)
        VALUES($1,$2,$3,'private',$4,'pending')`, [requestId, ownerId, clientId, payloadHash]);
      await db.query(`INSERT INTO ai_bot_private_messages(owner_id,request_id,role,content)
        VALUES($1,$2,'user',$3)`, [ownerId, requestId, content]);
      return { kind: 'generate' as const, requestId };
    }
    await db.query(`UPDATE ai_bot_requests SET status='pending',attempts=attempts+1,error_code=NULL,updated_at=clock_timestamp()
      WHERE id=$1`, [existing.id]);
    return { kind: 'generate' as const, requestId: existing.id };
  });

  if (claim.kind === 'replay') {
    startSse(res); sse(res, { content: claim.answer }); sse(res, { done: true }); res.end(); return;
  }

  const history = (await pool.query<StoredMessage>(`SELECT m.id,m.role,m.content,m.created_at AS "createdAt"
    FROM ai_bot_private_messages m JOIN ai_bot_requests r ON r.id=m.request_id
    WHERE m.owner_id=$1 AND m.request_id<>$2 AND (r.scope='private' AND (r.status='completed' OR m.role='user'))
    ORDER BY m.created_at DESC,m.id DESC LIMIT $3`, [ownerId, claim.requestId, PRIVATE_HISTORY_LIMIT])).rows.reverse();
  const boundedHistory: AfilliBotPromptMessage[] = [];
  let remaining = 10_000;
  for (const row of history) {
    if (remaining <= 0) break;
    const trimmed = row.content.slice(-Math.min(remaining, 3000));
    boundedHistory.push({ role: row.role, content: trimmed });
    remaining -= trimmed.length;
  }
  const messages: AfilliBotPromptMessage[] = [
    { role: 'system', content: systemPrompt(settings.personality, 'private') },
    ...boundedHistory,
    { role: 'user', content },
  ];
  const controller = new AbortController();
  let connectionClosed = false, answer = '';
  const onClose = () => { if (!res.writableEnded) { connectionClosed = true; controller.abort(); } };
  res.on('close', onClose);
  startSse(res);
  const started = Date.now();
  try {
    const usage = await model(messages, chunk => {
      if (answer.length >= MAX_ASSISTANT_TEXT) return;
      const next = chunk.slice(0, MAX_ASSISTANT_TEXT - answer.length);
      answer += next;
      if (!connectionClosed && next) sse(res, { content: next });
    }, controller.signal);
    answer = answer.trim();
    if (!answer) throw Object.assign(new Error('Empty model response'), { code: 'empty_response' });
    await transaction(async db => {
      const current = (await db.query<{ status: string }>(
        `SELECT status FROM ai_bot_requests WHERE id=$1 AND owner_id=$2 FOR UPDATE`, [claim.requestId, ownerId],
      )).rows[0];
      if (!current || current.status !== 'pending') return;
      await db.query(`INSERT INTO ai_bot_private_messages(owner_id,request_id,role,content)
        VALUES($1,$2,'assistant',$3) ON CONFLICT(request_id,role) DO NOTHING`, [ownerId, claim.requestId, answer]);
      await db.query(`UPDATE ai_bot_requests SET status='completed',error_code=NULL,updated_at=clock_timestamp()
        WHERE id=$1 AND status='pending'`, [claim.requestId]);
      await diagnostic(db, 'private', 'success', Date.now() - started, usage);
    });
    if (!connectionClosed) { sse(res, { done: true }); res.end(); }
  } catch (error) {
    const code = publicFailureCode(error);
    logger.warn({ errorCode: code, elapsedMs: Date.now() - started }, 'Afilli Bot yanıtı oluşturulamadı');
    await transaction(async db => {
      await db.query(`UPDATE ai_bot_requests SET status='failed',error_code=$2,updated_at=clock_timestamp()
        WHERE id=$1 AND owner_id=$3 AND status='pending'`, [claim.requestId, code, ownerId]);
      await diagnostic(db, 'private', 'error', Date.now() - started, undefined, code);
    });
    if (!connectionClosed) {
      sse(res, { error: { code: 'AI_UNAVAILABLE', message: BOT_UNAVAILABLE } });
      res.end();
    }
  } finally {
    res.off('close', onClose);
  }
}

export async function processAfilliBotMention(
  sourceMessageId: string,
  ownerId: string,
  roomId: string,
  body: string,
  model: AfilliBotModel = completeAfilliBotModel,
  notify: typeof notifyCommunityChat = notifyCommunityChat,
) {
  const payloadHash = hash(`${sourceMessageId}:${body}`);
  const claim = await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ai-bot-group:${sourceMessageId}`]);
    const existing = (await db.query<{ id: string; status: string; payload_hash: string; attempts: number; updated_at: Date }>(
      `SELECT id,status,payload_hash,attempts,updated_at FROM ai_bot_requests
       WHERE scope='group' AND source_message_id=$1 FOR UPDATE`, [sourceMessageId],
    )).rows[0];
    if (existing && existing.payload_hash !== payloadHash) return null;
    if (existing?.status === 'completed') return null;
    if (existing?.status === 'pending' && Date.now() - existing.updated_at.getTime() < 120_000) return null;
    if (existing && existing.attempts >= 5) return null;
    if (!existing) {
      const recent = (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM ai_bot_requests
        WHERE owner_id=$1 AND scope='group' AND created_at>now()-interval '1 minute'`, [ownerId])).rows[0].count;
      if (recent >= 6) return null;
      const requestId = randomUUID();
      await db.query(`INSERT INTO ai_bot_requests(id,owner_id,client_id,scope,payload_hash,status,source_message_id)
        VALUES($1,$2,$3,'group',$4,'pending',$5)`, [requestId, ownerId, randomUUID(), payloadHash, sourceMessageId]);
      return { requestId };
    }
    await db.query(`UPDATE ai_bot_requests SET status='pending',attempts=attempts+1,error_code=NULL,updated_at=clock_timestamp()
      WHERE id=$1`, [existing.id]);
    return { requestId: existing.id };
  });
  if (!claim) return null;

  const source = (await pool.query<{ room_id: string; sequence: string }>(
    `SELECT room_id,sequence::text FROM community_chat_messages WHERE id=$1 AND deleted_at IS NULL`, [sourceMessageId],
  )).rows[0];
  if (!source || source.room_id !== roomId) return null;
  const settings = await getAfilliBotSettings();
  const publicContext = (await pool.query<{ nickname: string; body: string }>(`SELECT u.nickname,m.body
    FROM community_chat_messages m JOIN community_users u ON u.id=m.sender_id
    WHERE m.room_id=$1 AND m.sequence<=$2::bigint AND m.deleted_at IS NULL AND m.type='text'
      AND m.body<>'' ORDER BY m.sequence DESC LIMIT $3`, [roomId, source.sequence, GROUP_HISTORY_LIMIT])).rows.reverse();
  const sourcePrompt = body.replace(/@AfilliBot\b/gi, 'Afilli Bot').trim();
  const contextText = publicContext.map(row => `${row.nickname}: ${row.body.slice(0, 1000)}`).join('\n').slice(-7000);
  const messages: AfilliBotPromptMessage[] = [
    { role: 'system', content: systemPrompt(settings.personality, 'group') },
    { role: 'user', content: `Herkese açık sohbet bağlamı:\n${contextText}\n\nKullanıcının isteği: ${sourcePrompt}` },
  ];
  let answer = '';
  const started = Date.now();
  try {
    const usage = await model(messages, chunk => { answer = (answer + chunk).slice(0, 2500); });
    answer = answer.trim();
    if (!answer) throw Object.assign(new Error('Empty model response'), { code: 'empty_response' });
    const messageId = randomUUID();
    await transaction(async db => {
      const current = (await db.query<{ status: string }>(
        `SELECT status FROM ai_bot_requests WHERE id=$1 FOR UPDATE`, [claim.requestId],
      )).rows[0];
      if (!current || current.status !== 'pending') return;
      await db.query(`INSERT INTO community_chat_messages(id,room_id,sender_id,client_id,payload_hash,body,type,reply_to_id)
        VALUES($1,$2,$3,$4,$5,$6,'text',$7)`, [
        messageId, roomId, AFILLI_BOT_ID, randomUUID(), hash(answer), answer, sourceMessageId,
      ]);
      await db.query(`UPDATE community_chat_messages SET change_sequence=nextval('community_chat_messages_change_sequence_seq')
        WHERE id=$1`, [sourceMessageId]);
      await db.query(`UPDATE ai_bot_requests SET status='completed',response_message_id=$2,error_code=NULL,updated_at=clock_timestamp()
        WHERE id=$1`, [claim.requestId, messageId]);
      await notify(db, 'sync', roomId);
      await diagnostic(db, 'group', 'success', Date.now() - started, usage);
    });
    return messageId;
  } catch (error) {
    const code = publicFailureCode(error);
    logger.warn({ errorCode: code, elapsedMs: Date.now() - started }, 'Afilli Bot ortak sohbet yanıtı oluşturulamadı');
    await transaction(async db => {
      const current = (await db.query<{ status: string }>(
        `SELECT status FROM ai_bot_requests WHERE id=$1 FOR UPDATE`, [claim.requestId],
      )).rows[0];
      if (current?.status === 'pending') {
        const fallbackId = randomUUID();
        await db.query(`INSERT INTO community_chat_messages(id,room_id,sender_id,client_id,payload_hash,body,type,reply_to_id)
          VALUES($1,$2,$3,$4,$5,$6,'text',$7)`, [
          fallbackId, roomId, AFILLI_BOT_ID, randomUUID(), hash(BOT_UNAVAILABLE), BOT_UNAVAILABLE, sourceMessageId,
        ]);
        await db.query(`UPDATE community_chat_messages SET change_sequence=nextval('community_chat_messages_change_sequence_seq')
          WHERE id=$1`, [sourceMessageId]);
        await db.query(`UPDATE ai_bot_requests SET status='completed',response_message_id=$2,error_code=$3,updated_at=clock_timestamp()
          WHERE id=$1 AND status='pending'`, [claim.requestId, fallbackId, code]);
        await notify(db, 'sync', roomId);
      }
      await diagnostic(db, 'group', 'error', Date.now() - started, undefined, code);
    });
    return null;
  }
}

export async function maybeReplyToAfilliBotMention(
  sourceMessageId: string,
  ownerId: string,
  roomId: string,
  body: string,
  model: AfilliBotModel = completeAfilliBotModel,
) {
  if (roomId !== COMMUNITY_CHAT_SHARED_ROOM_ID || !/@AfilliBot\b/i.test(body)) return null;
  return processAfilliBotMention(sourceMessageId, ownerId, roomId, body, model);
}

export function aiBotOfflineMessage() {
  return BOT_UNAVAILABLE;
}
