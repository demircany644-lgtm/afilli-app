export const STAFF_ROLE_APPEARANCE = {
  superadmin: { label: 'Super Admin', color: '#F6C453', badgeTextColor: '#281A02' },
  management: { label: 'Yönetim', color: '#B391FF', badgeTextColor: '#21133D' },
  admin: { label: 'Admin', color: '#FF7474', badgeTextColor: '#3A0B0B' },
  operator: { label: 'Operatör', color: '#49D8F0', badgeTextColor: '#08282F' },
  master: { label: 'Master', color: '#48D8B5', badgeTextColor: '#08281F' },
  vip: { label: 'VIP', color: '#FF83C6', badgeTextColor: '#351028' },
} as const;

export type StaffRole = keyof typeof STAFF_ROLE_APPEARANCE;
export type StaffIdentity = {
  role?: StaffRole;
  label?: string;
  color: string;
  badgeTextColor?: string;
};

export const STAFF_MESSAGE_BUBBLE_COLORS = {
  gold: '#FFC94A',
  purple: '#7937C6',
  lilac: '#C4A3FF',
  burgundy: '#80223D',
  pink: '#F06FAF',
  blue: '#4F90FF',
  aqua_blue: '#55D8CF',
  ice_blue: '#B6E5FF',
  dark_purple: '#30124F',
  black: '#16151A',
} as const;

export const STAFF_MESSAGE_TEXT_COLORS = {
  ...STAFF_MESSAGE_BUBBLE_COLORS,
  white: '#FFFFFF',
} as const;

export type StaffMessageBubbleColor = keyof typeof STAFF_MESSAGE_BUBBLE_COLORS;
export type StaffMessageTextColor = keyof typeof STAFF_MESSAGE_TEXT_COLORS;
export type StaffMessageStyle = { textColor: string | null; bubbleColor: string | null; nameColor: string | null };

export function isStaffRole(role: unknown): role is StaffRole {
  return typeof role === 'string' && Object.hasOwn(STAFF_ROLE_APPEARANCE, role);
}

export function staffIdentityForRole(role: unknown): StaffIdentity | null {
  if (!isStaffRole(role)) return null;
  return { role: role as StaffRole, ...STAFF_ROLE_APPEARANCE[role as StaffRole] };
}

function luminance(hex: string) {
  const channels = hex.slice(1).match(/.{2}/g);
  if (!channels || channels.length !== 3) return 0;
  const [red, green, blue] = channels.map((channel) => {
    const value = Number.parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function staffMessageContrastRatio(textColor: string, bubbleColor: string) {
  const foreground = luminance(STAFF_MESSAGE_TEXT_COLORS[textColor as StaffMessageTextColor] ?? '#000000');
  const background = luminance(STAFF_MESSAGE_BUBBLE_COLORS[bubbleColor as StaffMessageBubbleColor] ?? '#FFFFFF');
  return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
}

export function staffRoleColorContrastRatio(textColor: string, backgroundColor: string) {
  if (!/^#[0-9a-f]{6}$/i.test(textColor) || !/^#[0-9a-f]{6}$/i.test(backgroundColor)) return 0;
  const foreground = luminance(textColor);
  const background = luminance(backgroundColor);
  return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
}

export function isAccessibleStaffRoleAppearance(color: unknown, badgeTextColor: unknown) {
  return typeof color === 'string' && typeof badgeTextColor === 'string'
    && staffRoleColorContrastRatio(badgeTextColor, color) >= 4.5;
}

export function isAccessibleStaffMessageStyle(textColor: unknown, bubbleColor: unknown, nameColor: unknown = textColor) {
  if (textColor === null && bubbleColor === null && nameColor === null) return true;
  if (typeof textColor !== 'string' || typeof bubbleColor !== 'string'
    || !Object.hasOwn(STAFF_MESSAGE_TEXT_COLORS, textColor)
    || !Object.hasOwn(STAFF_MESSAGE_BUBBLE_COLORS, bubbleColor)
    || (nameColor !== null && (typeof nameColor !== 'string' || !Object.hasOwn(STAFF_MESSAGE_TEXT_COLORS, nameColor)))) return false;
  return staffMessageContrastRatio(textColor, bubbleColor) >= 4.5
    && staffMessageContrastRatio(typeof nameColor === 'string' ? nameColor : textColor, bubbleColor) >= 4.5;
}

function colorCase(column: string, colors: Record<string, string>) {
  const branches = Object.entries(colors).map(([key, value]) => `WHEN '${key}' THEN '${value}'`).join(' ');
  return `CASE ${column} ${branches} ELSE NULL END`;
}

/**
 * SQL expressions for public, non-sensitive display metadata. Only active server
 * roles receive staff styling; guest gray is based on an unexpired server session.
 */
export function staffIdentitySql(userIdSql: string, viewerIdSql = 'NULL::text') {
  const activeStaff = `a.user_id=${userIdSql} AND NOT a.disabled AND a.role IN
    ('superadmin','management','admin','operator','master','vip')`;
  const canViewStaffDetails = `EXISTS(SELECT 1 FROM afilli_auth_accounts viewer
    WHERE viewer.user_id=${viewerIdSql} AND NOT viewer.disabled
      AND viewer.role IN ('admin','management','superadmin'))`;
  const fallbackColor = `CASE a.role
    WHEN 'superadmin' THEN '${STAFF_ROLE_APPEARANCE.superadmin.color}'
    WHEN 'management' THEN '${STAFF_ROLE_APPEARANCE.management.color}'
    WHEN 'admin' THEN '${STAFF_ROLE_APPEARANCE.admin.color}'
    WHEN 'operator' THEN '${STAFF_ROLE_APPEARANCE.operator.color}'
    WHEN 'master' THEN '${STAFF_ROLE_APPEARANCE.master.color}'
    WHEN 'vip' THEN '${STAFF_ROLE_APPEARANCE.vip.color}' END`;
  const fallbackBadgeTextColor = `CASE a.role
    WHEN 'superadmin' THEN '${STAFF_ROLE_APPEARANCE.superadmin.badgeTextColor}'
    WHEN 'management' THEN '${STAFF_ROLE_APPEARANCE.management.badgeTextColor}'
    WHEN 'admin' THEN '${STAFF_ROLE_APPEARANCE.admin.badgeTextColor}'
    WHEN 'operator' THEN '${STAFF_ROLE_APPEARANCE.operator.badgeTextColor}'
    WHEN 'master' THEN '${STAFF_ROLE_APPEARANCE.master.badgeTextColor}'
    WHEN 'vip' THEN '${STAFF_ROLE_APPEARANCE.vip.badgeTextColor}' END`;
  const staff = `(SELECT jsonb_build_object(
      'color',COALESCE((SELECT appearance.color FROM community_chat_staff_role_appearances appearance
        WHERE appearance.role=a.role),${fallbackColor})
    ) || CASE WHEN ${canViewStaffDetails} THEN jsonb_build_object(
      'role',a.role,
      'label',CASE a.role
        WHEN 'superadmin' THEN 'Super Admin' WHEN 'management' THEN 'Yönetim'
        WHEN 'admin' THEN 'Admin' WHEN 'operator' THEN 'Operatör'
        WHEN 'master' THEN 'Master' WHEN 'vip' THEN 'VIP' END,
      'badgeTextColor',COALESCE((SELECT appearance.badge_text_color FROM community_chat_staff_role_appearances appearance
        WHERE appearance.role=a.role),${fallbackBadgeTextColor})
    ) ELSE '{}'::jsonb END
    FROM afilli_auth_accounts a WHERE ${activeStaff} LIMIT 1)`;
  const guest = `EXISTS(SELECT 1 FROM community_chat_guest_sessions g
    WHERE g.user_id=${userIdSql} AND g.expires_at>now())`;
  const staffStyle = `(SELECT json_build_object(
      'textColor',${colorCase('p.staff_text_color', STAFF_MESSAGE_TEXT_COLORS)},
      'bubbleColor',${colorCase('p.staff_bubble_color', STAFF_MESSAGE_BUBBLE_COLORS)},
      'nameColor',${colorCase('p.staff_name_color', STAFF_MESSAGE_TEXT_COLORS)}
    ) FROM afilli_auth_accounts a
    JOIN community_chat_user_preferences p ON p.user_id=a.user_id
    WHERE a.user_id=${userIdSql} AND NOT a.disabled AND p.staff_style_permission LIMIT 1)`;
  return {
    staff,
    usernameColor: `CASE WHEN ${guest} THEN '#A1A1AA' ELSE NULL END`,
    isGuest: guest,
    staffStyle,
  };
}
