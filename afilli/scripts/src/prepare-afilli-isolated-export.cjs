#!/usr/bin/env node
// Prepare a nested source workspace only. Never push, build, or alter destination files.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '../..');
const checkout = path.resolve(root, process.argv[2] || 'generated-artifacts/afilli-source-import-review');
assert.ok(checkout.startsWith(path.join(root, 'generated-artifacts') + path.sep));
const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim();
assert.equal(git('remote', 'get-url', 'origin'), 'https://github.replit.internal/demircany644-lgtm/afilli-app.git');
assert.equal(git('branch', '--show-current'), 'afilli/source-import');
const output = path.join(checkout, 'afilli');
assert.ok(!fs.existsSync(output), 'Refuse to replace an existing afilli directory');
const sourceGit = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const sourceCommit = sourceGit('rev-parse', 'HEAD');
const scopes = ['artifacts/afilli', 'artifacts/api-server', 'lib', 'scripts', 'docs'];
assert.equal(sourceGit('status', '--porcelain', '--untracked-files=no', '--', ...scopes,
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json', 'tsconfig.base.json'), '',
  'Commit concurrent product edits before taking a coherent snapshot');
const yamlName = fs.readdirSync(path.join(root, 'node_modules/.pnpm')).find(n => n.startsWith('yaml@'));
assert.ok(yamlName, 'Existing YAML dependency is required');
const YAML = require(path.join(root, 'node_modules/.pnpm', yamlName, 'node_modules/yaml'));
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const write = (p, bytes) => {
  const dest = path.resolve(output, p);
  assert.ok(dest.startsWith(output + path.sep));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes);
};
const forbidden = /(^|\/)(?:\.env[^/]*|\.replit[^/]*|\.agents|\.local|\.config|\.settings|\.vscode|\.expo|\.git|node_modules|dist|build|coverage|generated-artifacts|uploads|logs)(\/|$)|(?:credentials|service[-_]?account|google-services)\.json$|\.(?:pem|key|p12|pfx|jks|keystore|log|sqlite3?|db|tsbuildinfo|aab|apk|zip|tar|gz)$/i;
const selected = sourceGit('ls-files', '-z', '--', ...scopes).split('\0').filter(Boolean)
  .filter(p => !forbidden.test(p));
selected.push('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json', 'tsconfig.base.json');
// This reusable helper is new in the task's checkout.
if (!selected.includes('scripts/src/prepare-afilli-isolated-export.cjs')) selected.push('scripts/src/prepare-afilli-isolated-export.cjs');
const sourceHashes = new Map();
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
for (const p of selected.sort()) {
  assert.ok(!fs.lstatSync(path.join(root, p)).isSymbolicLink(), `Refuse symlink: ${p}`);
  const bytes = fs.readFileSync(path.join(root, p));
  assert.ok(bytes.length < 10 * 1024 * 1024, `Review large file separately: ${p}`);
  sourceHashes.set(p, sha(bytes));
  write(p, bytes);
}
const workspace = YAML.parse(read('pnpm-workspace.yaml'));
workspace.packages = ['artifacts/afilli', 'artifacts/api-server', 'lib/*', 'scripts'];
write('pnpm-workspace.yaml', YAML.stringify(workspace));
const lock = YAML.parse(read('pnpm-lock.yaml'));
lock.importers = Object.fromEntries(Object.entries(lock.importers).filter(([p]) =>
  p === '.' || scopes.some(scope => p === scope || p.startsWith(scope + '/'))));
const manifests = selected.filter(p => p.endsWith('package.json'));
for (const p of manifests) {
  const dir = path.posix.dirname(p);
  const manifest = JSON.parse(read(p));
  assert.ok(lock.importers[dir], `Missing lock importer: ${dir}`);
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(manifest[group] || {})) {
      const dep = lock.importers[dir][group]?.[name];
      assert.ok(dep && dep.specifier === spec, `Lock mismatch: ${p}: ${name}`);
      if (dep.version?.startsWith('link:')) {
        const target = path.posix.normalize(path.posix.join(dir, dep.version.slice(5)));
        assert.ok(lock.importers[target], `Workspace link escapes export: ${p}: ${name}`);
      }
    }
  }
}
write('pnpm-lock.yaml', YAML.stringify(lock, { lineWidth: 0 }));
write('.npmrc', 'auto-install-peers=false\nstrict-peer-dependencies=false\n');
write('.gitignore', 'node_modules/\n.env*\n.expo/\n.replit*\n.agents/\ndist/\nbuild/\ncoverage/\ngenerated-artifacts/\n*.tsbuildinfo\n.tsbuildinfo\n*.log\n*.jks\n*.keystore\n*.pem\n*.p12\n');
write('AKTARIM.md', `# Afilli bağımsız kaynak çalışma alanı

Bu klasör mevcut deponun dosyalarına dokunmadan eklenmiştir.
Kaynak anlık görüntüsü: ${sourceCommit}
Hedef ana dalın başlangıcı: ${git('rev-parse', 'origin/main')}

## Kullanım sınırları
- Bu, hazır AAB/APK veya mağaza yayını değildir.
- Kök dizin yerine bu afilli/ klasöründe çalışın.
- Bağımlılık kontrolü: pnpm install --frozen-lockfile --ignore-scripts
- pnpm sürümü kök package.json içindeki packageManager değeridir.
- Mobil kaynak: artifacts/afilli; API: artifacts/api-server.
- Ortam dosyaları, kullanıcı verileri ve anahtarlar dahil edilmemiştir.
- Önizlemeye ait Expo proje kimliği aynen korunmuştur; harici mağaza projesine
  bağlama veya Android sürüm hazırlığı bu aktarımın kapsamında değildir.
- Mevcut kök uygulamanın Expo kimliği ve yapılandırması değiştirilmemiştir.
- Android/EAS derlemesi, otomatik birleştirme ve üretim işlemi yapılmamıştır.
- Platform bağımlılık kısıtları kaynakla aynı kalmıştır; bu kontrol Windows,
  Android veya uzak derleme ortamında kurulumun çalıştığı anlamına gelmez.

Paket ve TypeScript yolları aynı göreli düzende korunmuştur.
Yalnız önizleme amaçlı mockup-sandbox bağımlılık girdisi aktarılmamıştır.
`);
// Scan all exported text, returning only file names if a credential is suspected.
const credentialPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{30,})\b/,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /https?:\/\/[^/\s:@]+:[^/\s@]+@/,
  /(?:postgres(?:ql)?|mysql):\/\/[^/\s:@]+:[^/\s@]+@/,
  /["']private_key["']\s*:\s*["'][^"']{20,}/,
];
const files = fs.readdirSync(output, { recursive: true }).filter(p => fs.statSync(path.join(output, p)).isFile());
let localTestConnections = 0;
for (const p of files) {
  assert.ok(!forbidden.test(p), `Forbidden export: ${p}`);
  const data = fs.readFileSync(path.join(output, p));
  if (!data.includes(0)) {
    let text = data.toString('utf8');
    if (p === 'artifacts/api-server/tests/social-links.mjs') {
      // Deliberately invalid URL in the rejection test, not an account credential.
      text = text.replace('https://' + 'user:password' + '@instagram.com/afilli', 'INVALID_URL_FIXTURE');
    }
    // Tests use dummy loopback-only database URLs; never exempt real hostnames.
    if (p.startsWith('artifacts/api-server/tests/')) {
      text = text.replace(/postgres(?:ql)?:\/\/[^'"\s]+/g, value => {
        try {
          const url = new URL(value);
          if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
            && /^(?:\/test|\/afilli_test)$/.test(url.pathname)) {
            localTestConnections++;
            return 'LOCAL_TEST_DATABASE';
          }
        } catch {}
        return value;
      });
    }
    assert.ok(!credentialPatterns.some(pattern => pattern.test(text)), `Possible credential: ${p}`);
  }
}
for (const [p, hash] of sourceHashes) {
  assert.equal(sha(fs.readFileSync(path.join(root, p))), hash, `Source changed during snapshot: ${p}`);
}
assert.equal(sourceGit('rev-parse', 'HEAD'), sourceCommit, 'Source commit changed during snapshot');
console.log(JSON.stringify({
  sourceCommit, baseCommit: git('rev-parse', 'origin/main'),
  files: files.length, manifests: manifests.length, credentialScan: 'passed', localTestConnections, output,
}, null, 2));
