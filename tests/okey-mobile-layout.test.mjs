import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getOkeyBackgroundVariant, getOkeyTileWidth } from '../lib/okey-layout.ts';

const tableScreen = readFileSync(new URL('../app/okey/[id].tsx', import.meta.url), 'utf8');

test('Okey chooses the composition suited to Android browser and app viewports', () => {
  assert.equal(getOkeyBackgroundVariant(720, 856), 'wide');
  assert.equal(getOkeyBackgroundVariant(412, 915), 'portrait');
  assert.equal(getOkeyBackgroundVariant(360, 800), 'portrait');
  assert.equal(getOkeyBackgroundVariant(320, 640), 'portrait');
  assert.equal(getOkeyBackgroundVariant(412, 0), 'portrait');
});

test('two-row Okey tiles stay within narrow and standard Android widths', () => {
  assert.equal(getOkeyTileWidth(320), 31);
  assert.equal(getOkeyTileWidth(360), 36);
  assert.equal(getOkeyTileWidth(412), 42);
  assert.equal(getOkeyTileWidth(720), 42);
});

test('the Android table displays a turn countdown and requests the shared server auto-play', () => {
  assert.match(tableScreen, /useAutoPlayTimedOkeyTurn/);
  assert.match(tableScreen, /table\.turnDeadlineAt/);
  assert.match(tableScreen, /autoPlayTurn\.mutate\(\{ id \}/);
  assert.match(tableScreen, /formatTurnTime\(turnSecondsLeft\)/);
});
