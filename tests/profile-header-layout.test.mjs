import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../components/profile/ProfileHeader.tsx', import.meta.url), 'utf8');

test('profile header groups identity, details, quick links, metrics, and actions', () => {
  for (const marker of [
    'testID="profile-header"',
    'style={st.profileCard}',
    'style={st.identity}',
    'style={st.about}',
    'style={st.quickLinks}',
    'style={st.stats}',
    'style={st.actions}',
  ]) {
    assert.ok(source.includes(marker), `missing profile section: ${marker}`);
  }
});

test('profile and cover photos continue to use the existing account image sources', () => {
  assert.match(source, /source=\{\{ uri: mediaUrl\(profile\.cover\) \}\} style=\{StyleSheet\.absoluteFill\} resizeMode="cover"/);
  assert.match(source, /GoldAvatar nickname=\{profile\.nickname\} avatar=\{profile\.avatar\}/);
});

test('profile actions and social link remain available after the layout change', () => {
  for (const marker of [
    'testID="profile-premium-link"',
    "router.push('/premium')",
    'testID="profile-stat-books"',
    'testID="profile-stat-followers"',
    'testID="profile-stat-following"',
    '<OfficialInstagramIcon />',
  ]) {
    assert.ok(source.includes(marker), `missing profile action: ${marker}`);
  }
  assert.doesNotMatch(source, /wallet|cüzdan/i);
});
