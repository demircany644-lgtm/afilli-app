import assert from 'node:assert/strict';
import { canAssignRole, canEnterAdminPanel, canManageRole, ADMIN_ROLE_RANK } from '../src/lib/role-policy.ts';

assert.deepEqual(
  Object.entries(ADMIN_ROLE_RANK).sort((a, b) => a[1] - b[1]).map(([role]) => role),
  ['user', 'vip', 'master', 'operator', 'admin', 'management', 'superadmin'],
);
assert.equal(canManageRole('management', 'admin'), true);
assert.equal(canManageRole('management', 'superadmin'), false);
assert.equal(canManageRole('admin', 'operator'), true);
assert.equal(canManageRole('admin', 'management'), false);
assert.equal(canManageRole('superadmin', 'superadmin'), true);
assert.equal(canAssignRole('management', 'admin'), true);
assert.equal(canAssignRole('management', 'management'), false);
assert.equal(canAssignRole('management', 'superadmin'), false);
assert.equal(canAssignRole('admin', 'operator'), true);
assert.equal(canAssignRole('admin', 'admin'), false);
assert.equal(canEnterAdminPanel('user'), false);
assert.equal(canEnterAdminPanel('admin'), true);
assert.equal(canEnterAdminPanel('superadmin'), true);
assert.equal(canEnterAdminPanel('management'), true);
assert.equal(canEnterAdminPanel('vip'), false);
console.log('PASS ordinary, admin, and superadmin account roles stay separate from VIP membership');
