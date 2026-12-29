import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('mobile app has no private Afilli Bot chat entry and redirects old links to the room', async () => {
  const [messages, room, profile, oldRoute] = await Promise.all([
    read('../app/messages.tsx'),
    read('../app/community-chat.tsx'),
    read('../app/people/[id].tsx'),
    read('../app/ai-chat.tsx'),
  ]);
  assert.doesNotMatch(messages, /messages-afilli-bot|Afilli Bot ile özel sohbet/);
  assert.doesNotMatch(room, /router\.push\('\/ai-chat'\)|Afilli Bot ile özel sohbet aç/);
  assert.match(profile, /label="Sohbet odasına git"[\s\S]*?go\('\/community-chat'\)/);
  assert.match(oldRoute, /Redirect href="\/community-chat"/);
});

test('mobile bot administration keeps the room-only policy and shared avatar setting', async () => {
  const admin = await read('../app/ai-bot-admin.tsx');
  assert.match(admin, /herkese açık odada karşılar/);
  assert.match(admin, /açıkça etiketlendiğinde yanıt verir/);
  assert.match(admin, /araç çağrıları kapalıdır/);
  assert.match(admin, /yasaklı kelimeleri sunucu denetler/);
  assert.match(admin, /<MediaField purpose="avatar"/);
  assert.match(admin, /avatarUploadId: avatar\.uploadId/);
  assert.match(admin, /auth\.role === 'superadmin'/);
  assert.doesNotMatch(admin, /Kişilik ve yanıt ilkeleri|Kullanım ve tanılama/);
});
