import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const canonical = await readFile(new URL('../tools/visual-story-canonical-book.sql', import.meta.url), 'utf8');
const scenes = await readFile(new URL('../tools/visual-story-scene-fields.sql', import.meta.url), 'utf8');

test('canonical migration keeps existing books normal and reuses Visual Story ids', () => {
  assert.match(canonical, /ADD COLUMN IF NOT EXISTS book_type text NOT NULL DEFAULT 'normal'/);
  assert.match(canonical, /stories\.id,\s*stories\.owner_id/);
  assert.match(canonical, /'visual_story'/);
  assert.match(canonical, /ON CONFLICT \(id\) DO UPDATE/);
  assert.match(canonical, /WHERE authored_books\.book_type = 'visual_story'/);
  assert.match(canonical, /FOREIGN KEY \(id\) REFERENCES authored_books\(id\) ON DELETE CASCADE/);
  assert.match(canonical, /RAISE EXCEPTION/);
});

test('Visual Story migrations do not reset books, payments, users, or chapters', () => {
  const sql = `${canonical}\n${scenes}`;
  assert.doesNotMatch(sql, /\b(TRUNCATE|DELETE FROM|DROP TABLE)\b/i);
  assert.doesNotMatch(sql, /ALTER TABLE\s+(visual_story_payments|community_users|visual_story_chapters)\b/i);
});

test('scene migration adds accessible fields and raises the technical text cap', () => {
  assert.match(scenes, /ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT ''/);
  assert.match(scenes, /ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT ''/);
  assert.match(scenes, /CHECK \(length\(body\) <= 20000\)/);
  assert.match(scenes, /CHECK \(length\(title\) <= 120\)/);
  assert.match(scenes, /CHECK \(length\(description\) <= 500\)/);
});
