import assert from 'node:assert/strict';
import { SendCommunityChatMessageBody } from '@workspace/api-zod';
import {
  STAFF_MESSAGE_BUBBLE_COLORS,
  STAFF_MESSAGE_TEXT_COLORS,
  STAFF_ROLE_APPEARANCE,
  isAccessibleStaffRoleAppearance,
  isAccessibleStaffMessageStyle,
  staffIdentityForRole,
  staffIdentitySql,
  staffMessageContrastRatio,
  staffRoleColorContrastRatio,
} from '../src/lib/staff-styling.ts';

const roles = Object.keys(STAFF_ROLE_APPEARANCE);
assert.deepEqual(roles, ['superadmin', 'management', 'admin', 'operator', 'master', 'vip']);
assert.equal(new Set(Object.values(STAFF_ROLE_APPEARANCE).map((role) => role.color)).size, roles.length);
for (const role of roles) {
  const identity = staffIdentityForRole(role);
  assert.equal(identity?.role, role);
  assert.ok(identity?.label);
  assert.match(identity?.color ?? '', /^#[0-9a-f]{6}$/i);
  assert.match(identity?.badgeTextColor ?? '', /^#[0-9a-f]{6}$/i);
  assert.ok(isAccessibleStaffRoleAppearance(identity.color, identity.badgeTextColor), `${role} badge colors need WCAG AA contrast`);
}
assert.equal(staffIdentityForRole('user'), null);
assert.equal(staffIdentityForRole('guest_123'), null);
assert.equal(isAccessibleStaffMessageStyle('black', 'gold'), true);
assert.equal(isAccessibleStaffMessageStyle('white', 'purple'), true);
assert.equal(isAccessibleStaffMessageStyle('white', 'gold'), false);
assert.equal(isAccessibleStaffMessageStyle(null, null), true);
assert.equal(isAccessibleStaffMessageStyle('unknown', 'gold'), false);
assert.ok(staffRoleColorContrastRatio('#000000', '#FFFFFF') >= 21);
assert.equal(isAccessibleStaffRoleAppearance('#FFFFFF', '#FFFFFF'), false);
for (const bubble of Object.keys(STAFF_MESSAGE_BUBBLE_COLORS)) {
  const readableText = Object.keys(STAFF_MESSAGE_TEXT_COLORS)
    .find((text) => staffMessageContrastRatio(text, bubble) >= 4.5);
  assert.ok(readableText, `${bubble} needs at least one WCAG AA text option`);
}
const sql = staffIdentitySql('u.id');
const managerSql = staffIdentitySql('u.id', '$2');
assert.match(sql.staff, /NOT a\.disabled/);
assert.match(sql.staff, /a\.role IN/);
assert.match(sql.staff, /'color',COALESCE/);
assert.match(sql.staff, /\|\| CASE WHEN EXISTS\(SELECT 1 FROM afilli_auth_accounts viewer/);
assert.match(sql.staff, /THEN jsonb_build_object\(\s*'role',a\.role/);
assert.match(managerSql.staff, /viewer\.user_id=\$2/);
assert.match(sql.isGuest, /expires_at>now\(\)/);
assert.match(sql.staffStyle, /community_chat_user_preferences/);
const forgedMessage = SendCommunityChatMessageBody.parse({
  clientId: '00000000-0000-4000-8000-000000000001',
  body: 'Synthetic role spoof attempt',
  staff: { role: 'superadmin', color: '#000000' },
  role: 'superadmin',
  color: '#000000',
});
assert.equal(forgedMessage.staff, undefined);
assert.equal(forgedMessage.role, undefined);
console.log(`PASS staff identity and contrast checks: public names receive colors only, manager viewers receive role details; ${roles.length} accessible ranks.`);
