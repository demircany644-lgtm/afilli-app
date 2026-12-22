import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getBottomNavigationTab } from '../lib/bottom-navigation.ts';
import { isFullscreenChatPath } from '../lib/fullscreen-chat.ts';

test('top-level destinations keep their own selected tab', () => {
  for (const [path, tab] of [
    ['/', 'home'],
    ['/library', 'library'],
    ['/write', 'write'],
    ['/messages', 'messages'],
    ['/profile', 'profile'],
  ]) {
    assert.equal(getBottomNavigationTab(path), tab, path);
  }
});

test('book and home-content pages keep the home section selected', () => {
  for (const path of [
    '/book/book-1',
    '/read/book-1',
    '/article/article-1',
    '/bulletin/bulletin-1',
    '/magazine/post-1',
    '/magazine/comments/post-1',
    '/bultenler',
    '/dergi',
  ]) {
    assert.equal(getBottomNavigationTab(path), 'home', path);
  }
});

test('book-management and profile subpages select their owning sections', () => {
  for (const path of ['/authored-book/book-1', '/authored-book/book-1/']) {
    assert.equal(getBottomNavigationTab(path), 'library', path);
  }
  for (const path of ['/profile-edit', '/profile-settings', '/people/reader-1']) {
    assert.equal(getBottomNavigationTab(path), 'profile', path);
  }
});

test('cross-section, administrative, and unmatched routes remain unselected', () => {
  for (const path of [
    '/search',
    '/saved',
    '/admin',
    '/premium',
    '/wallet',
    '/store',
    '/people',
    '/book/book-1/extra',
    '/profile-edit/other',
    '/unknown',
  ]) {
    assert.equal(getBottomNavigationTab(path), null, path);
  }
});

test('fullscreen chat and immersive video routes keep their existing unselected state', () => {
  for (const path of ['/chat/thread-1', '/writer-chat', '/community-chat', '/ozel', '/video/video-1']) {
    assert.equal(isFullscreenChatPath(path), true, path);
    assert.equal(getBottomNavigationTab(path), null, path);
  }
});

test('route normalization keeps trailing slashes and query strings from changing selection', () => {
  assert.equal(getBottomNavigationTab('/profile-edit/?prefillName=reader#form'), 'profile');
  assert.equal(getBottomNavigationTab('/library/'), 'library');
});

test('the custom bar uses the explicit route resolver for its active accessibility state', () => {
  const source = readFileSync(new URL('../components/BottomNavigation.tsx', import.meta.url), 'utf8');
  assert.match(source, /getBottomNavigationTab\(pathname\)/);
  assert.match(source, /const active = activeTab === item\.tab/);
  assert.match(source, /accessibilityState=\{\{ selected: active \}\}/);
});

test('the home header removes only its message shortcut and retains other controls and the bottom tab', () => {
  const home = readFileSync(new URL('../app/(tabs)/index.tsx', import.meta.url), 'utf8');
  const navigation = readFileSync(new URL('../components/BottomNavigation.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(home, /testID="open-messages"|header-messages-unread-dot|icon="chat"/);
  assert.match(home, /testID="open-search"/);
  assert.match(home, /testID="open-notifications"/);
  assert.match(home, /<ProfileButton ink=\{ink\} \/>/);
  assert.match(home, /<View style=\{st\.actions\}>[\s\S]*?testID="open-search"[\s\S]*?testID="open-notifications"[\s\S]*?<ProfileButton/);
  assert.match(home, /actions: \{ flexDirection: 'row', alignItems: 'center', gap: 4 \}/);
  assert.match(navigation, /testID: 'tab-messages'/);
  assert.match(navigation, /router\.navigate\(item\.path\)/);
});
