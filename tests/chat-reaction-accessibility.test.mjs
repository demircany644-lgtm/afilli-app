import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const communityChat = readFileSync(new URL('../app/community-chat.tsx', import.meta.url), 'utf8');
const directChat = readFileSync(new URL('../app/chat/[id].tsx', import.meta.url), 'utf8');

test('shared-room reaction summaries announce each reaction, total count, and selected state', () => {
  const start = communityChat.indexOf('{item.reactions.map(reaction => <View');
  const end = communityChat.indexOf('{item.replyCount > 0', start);
  assert.ok(start >= 0 && end > start, 'community reaction summary should exist');
  const summary = communityChat.slice(start, end);
  assert.match(summary, /accessible/);
  assert.match(summary, /accessibilityRole="text"/);
  assert.match(summary, /accessibilityLabel=\{`\$\{reaction\.emoji\} tepkisi, toplam \$\{reaction\.count\}`\}/);
  assert.match(summary, /accessibilityState=\{\{ selected: reaction\.selected \}\}/);
});

test('direct-message reaction summaries announce the total and selected state', () => {
  const start = directChat.indexOf('{!m.deletedAt && m.reactions.length > 0');
  const end = directChat.indexOf('{!m.deletedAt && activeReactionMessageId === m.id', start);
  assert.ok(start >= 0 && end > start, 'direct-message reaction summary should exist');
  const summary = directChat.slice(start, end);
  assert.match(summary, /accessibilityRole="button"/);
  assert.match(summary, /accessibilityLabel=\{`\$\{reaction\.emoji\} tepkisi, toplam \$\{reaction\.count\}`\}/);
  assert.match(summary, /accessibilityState=\{\{ selected: reaction\.selected \}\}/);
});

test('reaction pickers in both chats expose the selected state', () => {
  assert.match(communityChat, /accessibilityLabel=\{`\$\{emoji\} tepkisi`\} accessibilityState=\{\{ selected \}\}/);
  assert.match(directChat, /accessibilityLabel=\{`\$\{emoji\} tepkisi`\} accessibilityState=\{\{ selected \}\}/);
});
