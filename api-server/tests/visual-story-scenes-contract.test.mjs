import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { SaveVisualStoryChapterBody } from '@workspace/api-zod';

const chapterPayload = (scene) => ({
  title: 'Bölüm 1',
  expectedRevision: 1,
  saveId: randomUUID(),
  scenes: [{ position: 1, title: 'İlk karşılaşma', description: 'Akşam ışığında bir sokak.', body: 'Metin', mediaId: null, ...scene }],
});

test('accepts and preserves 20,000 characters including whitespace and markup-like text', () => {
  const body = `  <b>${'ö'.repeat(19_989)}</b>  `;
  assert.equal(body.length, 20_000);
  const parsed = SaveVisualStoryChapterBody.parse(chapterPayload({ body }));
  assert.equal(parsed.scenes[0].body, body);
});

test('rejects scene text longer than the documented limit', () => {
  const parsed = SaveVisualStoryChapterBody.safeParse(chapterPayload({ body: 'x'.repeat(20_001) }));
  assert.equal(parsed.success, false);
});

test('requires a scene title and an accessible image description', () => {
  assert.equal(SaveVisualStoryChapterBody.safeParse(chapterPayload({ title: '' })).success, true);
  assert.equal(SaveVisualStoryChapterBody.safeParse({
    ...chapterPayload({}),
    scenes: [{ position: 1, description: 'Açıklama', body: 'Metin', mediaId: null }],
  }).success, false);
  assert.equal(SaveVisualStoryChapterBody.safeParse({
    ...chapterPayload({}),
    scenes: [{ position: 1, title: 'Başlık', body: 'Metin', mediaId: null }],
  }).success, false);
});
