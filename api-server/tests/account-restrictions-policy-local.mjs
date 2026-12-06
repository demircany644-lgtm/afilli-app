import assert from 'node:assert/strict';
import { canSendMutedDirectMessageToRole } from '../src/lib/account-restrictions.ts';

assert.equal(canSendMutedDirectMessageToRole('admin'), true);
assert.equal(canSendMutedDirectMessageToRole('management'), true);
assert.equal(canSendMutedDirectMessageToRole('superadmin'), true);
assert.equal(canSendMutedDirectMessageToRole('operator'), false);
assert.equal(canSendMutedDirectMessageToRole('master'), false);
assert.equal(canSendMutedDirectMessageToRole('user'), false);
assert.equal(canSendMutedDirectMessageToRole(null), false);
console.log('PASS muted users can contact only authorized admin roles');
