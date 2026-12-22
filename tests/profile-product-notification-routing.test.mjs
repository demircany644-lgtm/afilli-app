import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const notifications = await readFile(new URL('../app/(tabs)/saved.tsx', import.meta.url), 'utf8');

test('profile-product purchase decisions appear and open the signed-in user profile', () => {
  assert.match(notifications, /profile_product: \{ icon: 'shopping-bag', label: 'Profil ürünü satın alımı' \}/);
  assert.match(notifications, /if \(n\.kind === 'profile_product'\)[\s\S]*?readBookNotification\(n\.id, actorRequest\(userId\)\)[\s\S]*?router\.push\('\/profile'\)/);
});
