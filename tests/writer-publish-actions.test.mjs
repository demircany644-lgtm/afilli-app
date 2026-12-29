import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const screenPath = new URL('../components/writer/WriterScreen.tsx', import.meta.url);

test('writer save and publish actions stay visible in a fixed row above bottom navigation', async () => {
  const source = await readFile(screenPath, 'utf8');
  const scrollEnd = source.indexOf('</KeyboardAwareScrollViewCompat>');
  const actionBarStart = source.indexOf('<View style={ws.actionBar} testID="writer-action-bar">');
  assert.ok(scrollEnd >= 0 && actionBarStart > scrollEnd, 'action bar must be outside the scrolling editor content');
  assert.match(source.slice(actionBarStart), /<View style=\{ws\.actionRow\}>[\s\S]*?testID="writer-save"[\s\S]*?testID="writer-publish"/);
  assert.match(source, /actionRow:\s*\{\s*flexDirection:\s*'row'/);
  assert.match(source, /actionButton:\s*\{\s*flex:\s*1,\s*minWidth:\s*0,\s*minHeight:\s*52,\s*height:\s*52/);
  assert.match(source, /<View style=\{ws\.actionBar\} testID="writer-action-bar">[\s\S]*?<\/View>\s*\) : null\}/);
});

test('writer action bar hides only in full-screen editor mode, which keeps its own save control', async () => {
  const source = await readFile(screenPath, 'utf8');
  assert.match(source, /\{!focus \? \([\s\S]*?<View style=\{ws\.actionBar\} testID="writer-action-bar">/);
  assert.match(source, /testID="writer-focus-save"/);
  assert.match(source, /testID="writer-focus-publish"/);
  assert.match(source, /accessibilityLabel="Taslağı kaydet"/);
});
