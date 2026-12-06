import assert from 'node:assert/strict';
import {
  STAFF_MESSAGE_BUBBLE_COLORS,
  STAFF_MESSAGE_TEXT_COLORS,
  STAFF_ROLE_APPEARANCE,
  isAccessibleStaffMessageStyle,
  staffIdentityForRole,
  staffIdentitySql,
  staffMessageContrastRatio,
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
}
assert.equal(staffIdentityForRole('user'), null);
assert.equal(staffIdentityForRole('guest_123'), null);
assert.equal(isAccessibleStaffMessageStyle('black', 'gold'), true);
assert.equal(isAccessibleStaffMessageStyle('white', 'purple'), true);
assert.equal(isAccessibleStaffMessageStyle('white', 'gold'), false);
assert.equal(isAccessibleStaffMessageStyle(null, null), true);
assert.equal(isAccessibleStaffMessageStyle('unknown', 'gold'), false);
for (const bubble of Object.keys(STAFF_MESSAGE_BUBBLE_COLORS)) {
  const readableText = Object.keys(STAFF_MESSAGE_TEXT_COLORS)
    .find((text) => staffMessageContrastRatio(text, bubble) >= 4.5);
  assert.ok(readableText, `${bubble} needs at least one WCAG AA text option`);
}
const sql = staffIdentitySql('u.id');
assert.match(sql.staff, /NOT a\.disabled/);
assert.match(sql.staff, /a\.role IN/);
assert.match(sql.isGuest, /expires_at>now\(\)/);
assert.match(sql.staffStyle, /community_chat_user_preferences/);
console.log(`PASS staff identity and contrast checks: ${roles.length} server-owned ranks; ${Object.keys(STAFF_MESSAGE_BUBBLE_COLORS).length} bubbles; WCAG AA pairs available.`);
