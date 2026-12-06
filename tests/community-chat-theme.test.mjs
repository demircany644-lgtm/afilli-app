import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const screen = read('../app/community-chat.tsx');
const hook = read('../hooks/useTheme.ts');
const nickname = read('../components/profile/StyledNickname.tsx');

test('community chat inherits the same selected app-wide color palette as other screens', () => {
  assert.match(screen, /return <CommunityChatScreenContent writerOnly=\{writerOnly\} guestSession=\{guestSession\} \/>/);
  assert.doesNotMatch(screen, /CommunityChatTheme/);
  assert.match(hook, /const theme = appearance\?\.theme \?\? 'classic'/);
  assert.doesNotMatch(hook, /CommunityChatThemeContext/);
});

test('staff usernames retain their role-only @ prefix and badge', () => {
  assert.match(nickname, /\{staff \? <Text>@<\/Text> : null\}\{children\}/);
  assert.match(nickname, /\{staff \? <Text style=\{\{ color: staff\.badgeTextColor, backgroundColor: staff\.color/);
});
