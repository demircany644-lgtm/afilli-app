import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { contrastRatio, readableForeground } from '../lib/community-chat-contrast.ts';
import { getThemeTokens } from '../lib/themePalettes.ts';

const chatSource = readFileSync(new URL('../app/community-chat.tsx', import.meta.url), 'utf8');
const themeIds = ['classic', 'lava', 'matSiyah', 'koyuLila', 'acikBordo', 'natural', 'kirikBeyaz'];
const staffNameColors = ['#F6C453', '#B391FF', '#FF7474', '#49D8F0', '#48D8B5', '#FF83C6', '#A1A1AA'];
const staffBubbleColors = ['#FFC94A', '#7937C6', '#C4A3FF', '#80223D', '#F06FAF', '#4F90FF',
  '#55D8CF', '#B6E5FF', '#30124F', '#16151A'];

test('staff and guest names remain readable on every app theme card', () => {
  for (const themeId of themeIds) {
    const card = getThemeTokens(themeId).magazine.card;
    const theme = getThemeTokens(themeId);
    assert.ok(contrastRatio(theme.magazine.text, card) >= 4.5, `${themeId}: message text is readable on cards`);
    assert.ok(contrastRatio(theme.magazine.muted, card) >= 4.5, `${themeId}: reply and time text is readable on cards`);
    assert.ok(contrastRatio(theme.social.bubbleMineText, theme.social.bubbleMine) >= 4.5,
      `${themeId}: own messages are readable on their bubbles`);
    for (const preferred of staffNameColors) {
      const actual = readableForeground(preferred, card, theme.magazine.text);
      assert.ok(contrastRatio(actual, card) >= 4.5, `${themeId}: ${preferred} is readable on ${card}`);
    }
  }
});

test('photo and personal backgrounds stay behind opaque message, quote and reaction surfaces', () => {
  assert.match(chatSource, /<SharedBackground id=\{selectedRoomColorOption \? null : roomBackgroundUpload\}/);
  assert.match(chatSource, /styles\.backdropWash,\s*\{ backgroundColor: bubbleColor/);
  assert.match(chatSource, /styles\.metaLine,\s*\{ backgroundColor: P\.card/);
  assert.match(chatSource, /styles\.replyPreview,\s*\{ backgroundColor: P\.card/);
  assert.match(chatSource, /styles\.bubble,\s*\{ backgroundColor: messageBubbleColor \?\? \(mine \? t\.social\.bubbleMine : P\.card\)/);
  assert.match(chatSource, /styles\.interactionChip,\s*\{ backgroundColor: P\.card/);
});

test('legacy staff message text always receives 4.5:1 contrast on its bubble', () => {
  for (const bubble of staffBubbleColors) {
    for (const preferred of [...staffBubbleColors, '#FFFFFF', '#000000', '#A1A1AA']) {
      const actual = readableForeground(preferred, bubble, '#2B211B');
      assert.ok(contrastRatio(actual, bubble) >= 4.5, `${preferred} is readable on ${bubble}`);
    }
  }
});
