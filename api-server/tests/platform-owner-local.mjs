import assert from 'node:assert/strict';
import { isPlatformOwner, PLATFORM_OWNER_IDENTIFIER_HASH } from '../src/lib/platform-owner.ts';
import {
  assertCanCommunicate, createAdminAccountRestriction, getActiveBan, liftAdminAccountRestriction,
} from '../src/lib/account-restrictions.ts';

assert.match(PLATFORM_OWNER_IDENTIFIER_HASH, /^[a-f0-9]{64}$/);
const queried = [];
const db = {
  async query(sql, values) {
    queried.push({ sql, values });
    return { rows: [{ user_id: 'verified-owner' }] };
  },
};

assert.equal(await isPlatformOwner(db, 'verified-owner'), true);
assert.equal(await isPlatformOwner(db, 'another-account'), false);
assert.equal(await getActiveBan('verified-owner', db), null);
await assert.doesNotReject(assertCanCommunicate(db, 'verified-owner'));
await assert.rejects(
  createAdminAccountRestriction(db, { id: 'another-admin', role: 'superadmin' },
    'verified-owner', 'ban', 'Synthetic owner protection test', null),
  /Sahip hesabına hesap kısıtlaması uygulanamaz/,
);
await assert.rejects(
  liftAdminAccountRestriction(db, { id: 'another-admin', role: 'superadmin' },
    'verified-owner', 'ban', 'Synthetic owner protection test'),
  /Sahip hesabındaki kısıtlama yönetilemez/,
);
assert.equal(queried.length, 6);
assert.ok(queried.every(({ sql, values }) =>
  sql.includes('identifier_hash=$1') && values[0] === PLATFORM_OWNER_IDENTIFIER_HASH));
console.log('PASS immutable platform-owner mapping lookup');
