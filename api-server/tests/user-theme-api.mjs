import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import { pool } from '@workspace/db';
import { hashPassword } from '../src/lib/auth-crypto.ts';
import { makeThemeSettings } from '@workspace/afilli-theme';

if (process.env.NODE_ENV === 'production') throw new Error('Synthetic theme tests are development-only.');
const base = process.env.AFFILLI_TEST_API_BASE
  || (process.env.REPLIT_DEV_DOMAIN ? `https://${process.env.REPLIT_DEV_DOMAIN}/api` : null);
if (!base) throw new Error('Set AFFILLI_TEST_API_BASE or run inside the Replit development environment.');

const tag = randomUUID().replaceAll('-', '');
const userIds = [`af_theme_${tag}_one`, `af_theme_${tag}_two`];
const emails = userIds.map((_, index) => `theme-${tag}-${index}@example.com`);
const password = `Theme-Synthetic-${randomUUID()}-7f`;
const origin = new URL(base).origin;
const sockets = [];
let checks = 0;

async function api(path, token, method = 'GET', body, expected = 200) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Afilli-Client': 'native',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, expected, `${method} ${path}: ${text}`);
  checks++;
  return text ? JSON.parse(text) : null;
}

function connect(token, claimedUserId) {
  return new Promise((resolve, reject) => {
    const socket = io(origin, {
      path: '/api/theme-socket.io',
      auth: { token, ...(claimedUserId ? { userId: claimedUserId } : {}) },
      transports: ['websocket'],
      reconnection: false,
      timeout: 7_000,
    });
    sockets.push(socket);
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Theme socket connection timed out.'));
    }, 8_000);
    socket.once('connect', () => { clearTimeout(timer); resolve(socket); });
    socket.once('connect_error', error => { clearTimeout(timer); reject(error); });
  });
}

function waitForTheme(socket, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Expected account theme event was not received.')), timeoutMs);
    socket.once('theme:updated', event => { clearTimeout(timer); resolve(event); });
  });
}

try {
  const passwordHash = await hashPassword(password);
  for (let index = 0; index < userIds.length; index++) {
    await pool.query('INSERT INTO community_users(id,nickname) VALUES($1,$2)',
      [userIds[index], `ThemeTest${index}${tag.slice(0, 5)}`]);
    await pool.query(`INSERT INTO afilli_auth_accounts(user_id,email,password_hash,email_verified)
      VALUES($1,$2,$3,true)`, [userIds[index], emails[index], passwordHash]);
  }
  const sessions = await Promise.all(emails.map(async email => {
    const result = await api('/auth/login', null, 'POST', { email, password });
    return result.token;
  }));
  const [ownerToken, otherToken] = sessions;

  await api('/user/theme', null, 'GET', undefined, 401);
  const initial = await api('/user/theme', ownerToken);
  assert.equal(initial.themeId, 'classic');
  assert.equal(initial.version, 0);
  checks += 2;

  const catalog = await api('/user/theme/available', ownerToken);
  assert.deepEqual(catalog.items.map(item => item.id),
    ['classic', 'lava', 'matSiyah', 'koyuLila', 'acikBordo', 'natural', 'kirikBeyaz']);
  checks++;

  const ownerSocketOne = await connect(ownerToken, userIds[1]);
  const ownerSocketTwo = await connect(ownerToken);
  const otherSocket = await connect(otherToken);
  let crossAccountEvent = false;
  otherSocket.on('theme:updated', () => { crossAccountEvent = true; });

  const chosen = makeThemeSettings('matSiyah', 'dark');
  const eventOne = waitForTheme(ownerSocketOne);
  const eventTwo = waitForTheme(ownerSocketTwo);
  const saved = await api('/user/theme', ownerToken, 'PUT', {
    themeId: chosen.themeId, mode: chosen.mode, colors: chosen.colors,
    expectedVersion: 0, userId: userIds[1],
  });
  assert.equal(saved.version, 1);
  assert.equal(saved.themeId, 'matSiyah');
  assert.deepEqual((await eventOne).themeSettings, saved);
  assert.deepEqual((await eventTwo).themeSettings, saved);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(crossAccountEvent, false, 'other account must not receive this theme');
  const otherTheme = await api('/user/theme', otherToken);
  assert.equal(otherTheme.themeId, 'classic', 'client-supplied userId must be ignored');
  checks += 5;

  const stale = await api('/user/theme', ownerToken, 'PUT', {
    themeId: 'natural', mode: 'light', colors: makeThemeSettings('natural').colors, expectedVersion: 0,
  }, 409);
  assert.equal(stale.themeSettings.version, 1);
  checks++;

  await api('/user/theme', ownerToken, 'PUT', {
    themeId: 'matSiyah', mode: 'dark',
    colors: { ...saved.colors, primary: 'not-a-color' }, expectedVersion: 1,
  }, 400);
  const modeSaved = await api('/user/theme/mode', ownerToken, 'PUT', { mode: 'light', expectedVersion: 1 });
  assert.equal(modeSaved.version, 2);
  assert.equal(modeSaved.mode, 'light');
  const customColors = { ...modeSaved.colors, primary: '#445566' };
  const colorSaved = await api('/user/theme/colors', ownerToken, 'PUT', { colors: customColors, expectedVersion: 2 });
  assert.equal(colorSaved.version, 3);
  assert.equal(colorSaved.colors.primary, '#445566');
  const offlineSync = await api('/user/theme/sync', ownerToken, 'POST', {
    themeId: 'natural', mode: 'dark', colors: makeThemeSettings('natural', 'dark').colors, expectedVersion: 3,
  });
  assert.equal(offlineSync.version, 4);
  assert.equal(offlineSync.themeId, 'natural');
  assert.equal((await api('/user/theme', ownerToken)).version, 4);
  checks += 5;

  await new Promise((resolve, reject) => {
    const unauthorized = io(origin, {
      path: '/api/theme-socket.io', auth: { token: 'x'.repeat(43) },
      transports: ['websocket'], reconnection: false, timeout: 5000,
    });
    sockets.push(unauthorized);
    const timer = setTimeout(() => { unauthorized.disconnect(); reject(new Error('Invalid socket token was accepted or timed out.')); }, 6000);
    unauthorized.once('connect_error', () => { clearTimeout(timer); unauthorized.disconnect(); resolve(); });
    unauthorized.once('connect', () => { clearTimeout(timer); unauthorized.disconnect(); reject(new Error('Invalid socket token was accepted.')); });
  });
  checks++;
  console.log(`User theme API and realtime checks passed: ${checks}`);
} finally {
  for (const socket of sockets) socket.disconnect();
  await pool.query('DELETE FROM afilli_auth_sessions WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
  await pool.query('DELETE FROM afilli_auth_accounts WHERE user_id=ANY($1::text[])', [userIds]).catch(() => {});
  await pool.query('DELETE FROM community_users WHERE id=ANY($1::text[])', [userIds]).catch(() => {});
}
