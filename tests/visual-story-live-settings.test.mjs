import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('visual story admin settings show validation and save feedback next to the controls', async () => {
  const source = await read('../components/visual-story/AdminVisualStoryDashboard.tsx');
  const settingsCard = source.slice(source.indexOf('Erişim ve talep ayarları'), source.indexOf('Dekont onayı bekleyen ödemeler'));
  assert.match(source, /settingsReason\.trim\(\)\.length < 3/);
  assert.match(source, /setSettingsFeedback\(\{\s*tone: 'error'/);
  assert.match(settingsCard, /admin-visual-story-settings-feedback/);
  assert.match(settingsCard, /placeholder="Değişiklik gerekçesi \(en az 3 karakter\)"/);
  assert.match(settingsCard, /disabled=\{updateSettings\.isPending\}/);
  assert.match(source, /queryClient\.setQueryData\(settingsKey, saved\)/);
  assert.match(source, /getGetVisualStoryAccessQueryKey\(\)/);
});

test('author access price and availability refresh at most five seconds after an admin change', async () => {
  const [mobileLibrary, webRoutes, webAdmin] = await Promise.all([
    read('../components/visual-story/VisualStoryLibrary.tsx'),
    read('../afilli-web/src/pages/visual-stories.tsx'),
    read('../afilli-web/src/pages/visual-stories.tsx'),
  ]);
  assert.match(mobileLibrary, /getGetVisualStoryAccessQueryKey\(\), staleTime: 0, refetchInterval: 5_000/);
  assert.match(webRoutes, /getGetVisualStoryAccessQueryKey\(\), enabled: !!user, staleTime: 0,[\s\S]*?refetchInterval: 5_000/);
  assert.match(webAdmin, /qc\.invalidateQueries\(\{queryKey:getGetVisualStoryAccessQueryKey\(\)\}\)/);
});
