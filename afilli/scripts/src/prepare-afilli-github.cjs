#!/usr/bin/env node
// Export tracked product files into a separate checkout; never alter the main checkout.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '../..');
const output = path.resolve(root, process.argv[2] || 'generated-artifacts/github-release-review');
assert.ok(output.startsWith(path.join(root, 'generated-artifacts') + path.sep));
const git = (...args) => execFileSync('git', ['-C', output, ...args], { encoding: 'utf8' }).trim();
assert.equal(git('remote', 'get-url', 'origin'), 'https://github.replit.internal/demircany644-lgtm/afilli-app.git');
const baseSha = git('rev-parse', 'origin/main');
const yamlName = fs.readdirSync(path.join(root, 'node_modules/.pnpm')).find(n => n.startsWith('yaml@'));
assert.ok(yamlName, 'Install the existing workspace dependencies first.');
const YAML = require(path.join(root, 'node_modules/.pnpm', yamlName, 'node_modules/yaml'));
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const readOut = p => fs.readFileSync(path.join(output, p), 'utf8');
const write = (p, content) => {
  const target = path.resolve(output, p);
  assert.ok(target.startsWith(output + path.sep));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
};
const json = (p, value) => write(p, JSON.stringify(value, null, 2) + '\n');
const mappings = [
  ['artifacts/afilli', '.'],
  ['artifacts/api-server', 'api-server'],
  ...['api-client-react', 'api-spec', 'api-zod', 'db', 'integrations-openai-ai-server', 'reader-core']
    .map(n => [`lib/${n}`, n]),
];
function mapped(p) {
  for (const [src, dest] of mappings) {
    if (p === src) return dest;
    if (p.startsWith(src + '/')) return path.posix.join(dest, p.slice(src.length + 1));
  }
  throw new Error(`Unmapped workspace path: ${p}`);
}
const originalApp = JSON.parse(git('show', `${baseSha}:app.json`));
const originalEas = JSON.parse(git('show', `${baseSha}:eas.json`));
assert.equal(originalApp.expo.extra.eas.projectId, '79fa2605-dc0c-49fe-aa68-f8e25615de8e');
const originals = git('ls-files', '-z').split('\0').filter(Boolean);
const retired = [
  'api-server/src/middlewares/clerkProxyMiddleware.ts',
  'api-server/src/lib/profile-social.ts',
  'tests/profile-social.test.mjs',
];
const tracked = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' })
  .split('\0').filter(Boolean);
let copied = 0;
for (const src of tracked) {
  if (!mappings.some(([prefix]) => src.startsWith(prefix + '/'))) continue;
  if (/\/(?:\.expo|dist|node_modules|\.replit-artifact)\//.test(src)) continue;
  assert.ok(!/(^|\/)(?:\.env(?:\..*)?|credentials\.json)$|\.(?:jks|keystore|pem|p12|log|sqlite)$/.test(src),
    `Private file must not be exported: ${src}`);
  assert.ok(!fs.lstatSync(path.join(root, src)).isSymbolicLink(), `Unexpected symlink: ${src}`);
  const dest = mapped(src);
  let data = fs.readFileSync(path.join(root, src));
  if (/\.(?:[cm]?[jt]sx?|json|yaml|yml|md|html|sh)$/.test(src)) {
    let text = data.toString('utf8');
    text = text.replace(/(?:\.\.\/)+lib\/(api-client-react|api-spec|api-zod|db|integrations-openai-ai-server|reader-core)/g,
      (match, name, offset) => {
        const prefix = text.slice(Math.max(0, offset - 1), offset);
        if (!/['"]/.test(prefix)) return match;
        return path.posix.relative(path.posix.dirname(dest), name) || '.';
      });
    if (dest !== 'tsconfig.json') text = text.replaceAll('../../tsconfig.base.json', '../tsconfig.base.json');
    text = text.replaceAll('artifacts/afilli/assets/', 'assets/');
    if (dest.startsWith('api-server/tests/') || dest.startsWith('api-server/tools/')) {
      text = text.replaceAll('../../afilli/', '../../')
        .replaceAll('../../../generated-artifacts/', '../../generated-artifacts/');
    }
    assert.ok(!/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bsk_(?:live|test)_[A-Za-z0-9]{16,}|\bgh[pousr]_[A-Za-z0-9]{25,}/.test(text),
      `Possible credential in ${src}`);
    data = Buffer.from(text);
  }
  write(dest, data);
  copied++;
}
// External Expo project identity belongs to GitHub, not the managed preview.
const app = JSON.parse(readOut('app.json'));
app.expo.slug = originalApp.expo.slug;
app.expo.owner = originalApp.expo.owner;
app.expo.extra = { ...app.expo.extra, eas: originalApp.expo.extra.eas };
assert.equal(app.expo.android.package, originalApp.expo.android.package);
assert.ok(app.expo.android.versionCode > originalApp.expo.android.versionCode);
json('app.json', app);
const pkg = JSON.parse(readOut('package.json'));
pkg.packageManager = JSON.parse(read('package.json')).packageManager;
pkg.scripts.typecheck = 'pnpm run typecheck:libs && tsc -p tsconfig.json --noEmit';
pkg.scripts['typecheck:libs'] = 'tsc --build tsconfig.libs.json';
pkg.scripts['check:install'] = 'pnpm install --frozen-lockfile';
json('package.json', pkg);
for (const profile of Object.values(originalEas.build)) {
  profile.pnpm = pkg.packageManager.split('@')[1];
}
originalEas.cli.appVersionSource = 'local';
json('eas.json', originalEas);
const ts = JSON.parse(readOut('tsconfig.json'));
ts.references = [{ path: './api-client-react' }, { path: './reader-core' }];
ts.exclude = ['node_modules', ...mappings.slice(1).map(([, dest]) => dest), 'generated-artifacts'];
json('tsconfig.json', ts);
json('tsconfig.libs.json', {
  files: [], references: ['api-client-react', 'api-zod', 'db', 'integrations-openai-ai-server', 'reader-core'].map(p => ({ path: './' + p })),
});
write('tsconfig.base.json', read('tsconfig.base.json'));
// Code generation must use the flattened package layout, too.
write('api-spec/orval.config.ts', readOut('api-spec/orval.config.ts')
  .replace('path.resolve(__dirname, "..", "..")', 'path.resolve(__dirname, "..")')
  .replaceAll('path.resolve(root, "lib", ', 'path.resolve(root, '));
const workspace = YAML.parse(read('pnpm-workspace.yaml'));
workspace.packages = mappings.slice(1).map(([, dest]) => dest);
write('pnpm-workspace.yaml', YAML.stringify(workspace));
const lock = YAML.parse(read('pnpm-lock.yaml'));
lock.importers = Object.fromEntries(mappings.map(([src, dest]) => {
  const importer = lock.importers[src];
  assert.ok(importer, `Missing lock importer ${src}`);
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const dep of Object.values(importer[group] || {})) {
      if (!dep.version?.startsWith('link:')) continue;
      const originalTarget = path.posix.normalize(path.posix.join(src, dep.version.slice(5)));
      dep.version = 'link:' + path.posix.relative(dest, mapped(originalTarget));
    }
  }
  return [dest, importer];
}));
write('pnpm-lock.yaml', YAML.stringify(lock, { lineWidth: 0 }));
// Keep historical docs, but point obsolete auth instructions to the new source.
write('ANDROID-GIRIS-YAPILANDIRMASI.md',
  '# Android giriş ayarı\n\nClerk ve Google ile giriş kaldırıldı. `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` eklemeyin.\n' +
  'Yalnızca `EXPO_PUBLIC_DOMAIN` gerekir (HTTPS API sunucusunun alan adı, protokol/yol olmadan).\n' +
  'Hesap geçişi ve güvenli yayın sırası için `docs/EMAIL-AUTH-GECISI.md` ve `GITHUB-AKTARIMI.md` dosyalarına bakın.\n');
write('GITHUB-AKTARIMI.md', `# Afilli ${app.expo.version} — inceleme dalı

Bu dal mevcut main (${baseSha}) üzerine hazırlandı. Ana dal ve canlı uygulama değiştirilmedi.
Android paket kimliği ve mevcut Expo proje bağlantısı korundu. Sürüm kodu ${app.expo.android.versionCode}.

## Kontroller
- pnpm sürümü: ${pkg.packageManager}
- pnpm install --frozen-lockfile
- pnpm run typecheck
- pnpm --filter @workspace/api-server run typecheck
- node --test tests/native-auth-env.test.mjs

Clerk anahtarı artık istenmez. EXPO_PUBLIC_DOMAIN yalnızca güncel ve uyumlu API sunucusunu göstermeli.
Bu dal AAB değildir; mağazaya gönderim veya üretim veritabanı değişikliği yapmaz.
Canlı API ve eski hesapların doğrulanmış geçişi tamamlanmadan bu kaynağı yayımlamayın.
Eski kurulumun üzerine güncelleyerek taslakları koruyun; uygulama verilerini silmeyin.
Önceki sürüme ait DOGRULAMA.json ve DOSYA_LISTESI_SHA256.json yeni dalı doğrulamaz.

## Bilerek kaldırılan eski kaynaklar
Yeni uygulamada kullanılmayan Clerk proxy ara katmanı, eski kişisel sosyal bağlantı
yardımcısı ve ona ait eski test kaldırıldı. Geçmişleri Git geçmişinde korunur.
Diğer mevcut dosyalar korunmuştur.
`);
for (const p of retired) {
  assert.ok(!tracked.some(src => mappings.some(([prefix]) => src.startsWith(prefix + '/')) && mapped(src) === p));
  fs.rmSync(path.join(output, p), { force: true });
}
// Only the three explicitly superseded source files above may disappear.
for (const p of originals) {
  if (!retired.includes(p)) assert.ok(fs.existsSync(path.join(output, p)), `Existing file disappeared: ${p}`);
}
console.log(JSON.stringify({ baseSha, copied, version: app.expo.version, versionCode: app.expo.android.versionCode, output }));
