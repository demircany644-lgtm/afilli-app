import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { getCommunityChatMessageById } from '../src/lib/community-chat-read.ts';
import { persistCommunityChatMessage } from '../src/routes/community-chat.ts';

if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || !process.env.REPLIT_DEV_DOMAIN) {
  throw new Error('Community chat book-share tests are restricted to the development database.');
}

const client = await pool.connect();
const ownerId = `cht-book-owner-${randomUUID()}`;
const otherId = `cht-book-other-${randomUUID()}`;
const bookId = randomUUID();
const otherBookId = randomUUID();
const draftBookId = randomUUID();
const hiddenBookId = randomUUID();
const clientId = randomUUID();
let transactionOpen = false;

function input(id, sharedBookId, body = '') {
  return { clientId: id, body, gif: null, uploadId: null, bookId: sharedBookId };
}

async function insertBook(id, authorId, localId, publication = 'published', moderationHidden = false) {
  await client.query(`INSERT INTO public.authored_books
    (id,author_id,local_id,title,body,cover,writer_data,publication,moderation_hidden)
    VALUES($1,$2,$3,$4,'Synthetic chapter content','/api/synthetic-cover.jpg','{}'::jsonb,$5,$6)`,
  [id, authorId, localId, `Synthetic ${localId}`, publication, moderationHidden]);
}

try {
  await client.query('BEGIN');
  transactionOpen = true;
  await client.query('INSERT INTO public.community_users(id,nickname) VALUES($1,$2),($3,$4)',
    [ownerId, 'Synthetic CHT author', otherId, 'Synthetic other author']);
  await insertBook(bookId, ownerId, 'published');
  await insertBook(otherBookId, otherId, 'other-published');
  await insertBook(draftBookId, ownerId, 'draft', 'draft');
  await insertBook(hiddenBookId, ownerId, 'hidden', 'published', true);

  const createdId = await persistCommunityChatMessage(client, ownerId, input(clientId, bookId));
  const repeatedId = await persistCommunityChatMessage(client, ownerId, input(clientId, bookId));
  assert.equal(repeatedId, createdId, 'Repeating the same client ID must return the original book message.');
  const duplicateCount = await client.query(`SELECT count(*)::int AS count FROM public.community_chat_messages
    WHERE sender_id=$1 AND client_id=$2`, [ownerId, clientId]);
  assert.equal(duplicateCount.rows[0].count, 1);

  const shared = await getCommunityChatMessageById(createdId, client);
  assert.equal(shared.type, 'book');
  assert.equal(shared.sharedBook.id, bookId);
  assert.equal(shared.sharedBook.title, 'Synthetic published');
  assert.equal(shared.sharedBook.coverUrl, '/api/synthetic-cover.jpg');
  assert.equal(shared.sharedBook.author.id, ownerId);
  assert.equal(shared.sharedBook.author.nickname, 'Synthetic CHT author');
  assert.equal(shared.sharedBook.author.avatar, null);

  await assert.rejects(
    persistCommunityChatMessage(client, ownerId, input(randomUUID(), otherBookId)),
    (error) => error?.status === 422,
    'A user cannot share another author’s book.',
  );
  await assert.rejects(
    persistCommunityChatMessage(client, ownerId, input(randomUUID(), draftBookId)),
    (error) => error?.status === 422,
    'A draft must not be shared as a published card.',
  );
  await assert.rejects(
    persistCommunityChatMessage(client, ownerId, input(randomUUID(), hiddenBookId)),
    (error) => error?.status === 422,
    'A moderation-hidden book must not be shared.',
  );
  await assert.rejects(
    persistCommunityChatMessage(client, ownerId, input(clientId, bookId, 'Changed payload')),
    (error) => error?.status === 409,
    'Reusing a client ID with a different payload must conflict.',
  );
  await assert.rejects(
    persistCommunityChatMessage(client, ownerId, {
      clientId: randomUUID(), body: '', gif: { id: 'synthetic' }, uploadId: null, bookId,
    }),
    (error) => error?.status === 400,
    'A book card cannot be mixed with a GIF payload.',
  );

  await client.query('UPDATE public.authored_books SET moderation_hidden=true WHERE id=$1', [bookId]);
  const noLongerPublic = await getCommunityChatMessageById(createdId, client);
  assert.equal(noLongerPublic.type, 'book');
  assert.equal(noLongerPublic.sharedBook, null, 'A book removed from public view must not leak its card data.');

  await client.query('ROLLBACK');
  transactionOpen = false;
  console.log('PASS isolated real-PostgreSQL CHT book sharing: owned published book accepted; foreign, draft and hidden books rejected; idempotency and visibility enforced; all fixtures rolled back.');
} finally {
  if (transactionOpen) await client.query('ROLLBACK');
  client.release();
  await pool.end();
}
