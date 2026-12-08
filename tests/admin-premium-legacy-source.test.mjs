import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../app/admin.tsx', import.meta.url), 'utf8');

test('billing-off legacy Premium rows show a historical label and only free decision buttons', () => {
  const legacyBranch = source.split("app.status === 'paid_approved' && !billingActive ? <>")[1]
    ?.split("</> : app.status === 'paid_approved'")[0];
  assert.ok(legacyBranch, 'legacy payment-approved branch should exist');
  assert.match(source, /Eski ödeme · yönetici kararı/);
  assert.match(legacyBranch, /Bu eski ödeme bekleyen kayıttır\. Ücret alınmaz/);
  assert.match(legacyBranch, /label="Ücretsiz onayla"/);
  assert.match(legacyBranch, /decide\(app\.id, 'free'\)/);
  assert.match(legacyBranch, /label="Reddet"/);
  assert.match(legacyBranch, /decide\(app\.id, 'reject'\)/);
  assert.doesNotMatch(legacyBranch, /Ücretli onayla|decide\(app\.id, 'paid'\)/);
});

test('legacy decision buttons persist the reason and refresh the administrator queue', () => {
  assert.match(source, /if \(reason\.trim\(\)\.length < 3 \|\| busyId\)/);
  assert.match(source, /decision\.mutateAsync\(\{ id, data: \{ decision: choice, reason: reason\.trim\(\) \} \}\)/);
  assert.match(source, /invalidateQueries\(\{ queryKey: scoped\(getGetAdminPremiumApplicationsQueryKey\(params\), userId\) \}\)/);
});
