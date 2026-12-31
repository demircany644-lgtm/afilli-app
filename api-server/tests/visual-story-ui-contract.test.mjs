import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const [mobileWriter, webWriter, mobileEditor, webStories, nativeDiscovery, webCards, webHome, webCss, visualStoryApi, bulletinApi] = await Promise.all([
  read('../../components/writer/WriterStart.tsx'),
  read('../../afilli-web/src/pages/writer.tsx'),
  read('../../components/visual-story/VisualStoryEditor.tsx'),
  read('../../afilli-web/src/pages/visual-stories.tsx'),
  read('../../components/discovery/parts.tsx'),
  read('../../afilli-web/src/lib/afilli.tsx'),
  read('../../afilli-web/src/pages/home.tsx'),
  read('../../afilli-web/src/index.css'),
  read('../src/routes/visual-stories.ts'),
  read('../src/routes/bulletins.ts'),
]);

test('Android and web offer both persisted book types from the writer entry', () => {
  assert.match(mobileWriter, /Normal Kitap Yaz/);
  assert.match(mobileWriter, /Görsel Hikâye Yaz/);
  assert.match(webWriter, /Normal Kitap Yaz/);
  assert.match(webWriter, /Görsel Hikâye Yaz/);
});

test('scene editors retain titles, image descriptions, long text, preview, and ordering controls', () => {
  for (const editor of [mobileEditor, webStories]) {
    assert.match(editor, /title/);
    assert.match(editor, /description/);
    assert.match(editor, /20000/);
    assert.match(editor, /preview/i);
    assert.match(editor, /visual-story-scene-add/);
    assert.match(editor, /visual-story-scene-remove-/);
    assert.match(editor, /visual-story-scene-up-/);
    assert.match(editor, /visual-story-scene-down-/);
  }
  assert.match(webStories, /draggable/);
  assert.match(webStories, /onDrop/);
});

test('discovery cards route Visual Stories to their dedicated readers and preserve landscape covers', () => {
  assert.match(nativeDiscovery, /bookType === 'visual_story'/);
  assert.match(nativeDiscovery, /Math\.round\(w \* 9 \/ 16\)/);
  assert.match(webCards, /book\.bookType === 'visual_story'/);
  assert.match(webCards, /aspect-\[16\/9\]/);
  assert.match(webHome, /home-visual-story-section/);
  assert.match(webHome, /aspect-\[16\/9\]/);
  assert.match(webCss, /\.vs-button\s*\{[^}]*min-height:48px/);
  assert.match(webCss, /\.vs-scene-order button\s*\{[^}]*min-height:48px/);
});

test('public visual-story and bulletin JSON endpoints do not enter search results', () => {
  for (const source of [visualStoryApi, bulletinApi]) {
    assert.match(source, /router\.use\(\(req, res, next\) => \{\s*if \(req\.method === 'GET'\) res\.setHeader\('X-Robots-Tag', 'noindex, nofollow'\);/);
  }
});

test('anonymous discovery filters visual stories and bulletins to published, visible records', () => {
  assert.match(visualStoryApi, /WHERE b\.status='published' AND NOT b\.moderation_hidden/);
  assert.match(bulletinApi, /FROM bulletins WHERE NOT moderation_hidden/);
});
