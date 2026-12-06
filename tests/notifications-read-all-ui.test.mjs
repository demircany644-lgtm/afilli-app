import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const screen = await readFile(new URL('../app/(tabs)/saved.tsx', import.meta.url), 'utf8');

test('the inbox offers a small read-all action only when there are unread notifications', () => {
  assert.match(screen, /unread > 0 && userId/);
  assert.match(screen, /testID="notifications-mark-all-read"/);
  assert.match(screen, /accessibilityLabel="Tüm bildirimleri okudum"/);
  assert.match(screen, /markAllText: \{[^}]*fontSize: 12/);
});

test('read-all persists on the server then refreshes the shared unread count', () => {
  assert.match(screen, /await readAllBookNotifications\(actorRequest\(userId\)\)/);
  assert.match(screen, /await readAllBookNotifications\(actorRequest\(userId\)\);\s+refresh\(\);/);
  assert.match(screen, /Bildirimler okundu olarak işaretlenemedi/);
});
