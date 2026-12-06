import type { AdminRole } from '@workspace/api-zod';

export const ADMIN_ROLE_RANK: Record<AdminRole, number> = {
  user: 1,
  vip: 2,
  master: 3,
  operator: 4,
  admin: 5,
  management: 6,
  superadmin: 7,
};

export function canManageRole(actor: AdminRole, target: AdminRole) {
  return actor === 'superadmin' || ADMIN_ROLE_RANK[actor] > ADMIN_ROLE_RANK[target];
}

export function canAssignRole(actor: AdminRole, target: AdminRole) {
  if (actor === 'superadmin') return true;
  return (actor === 'management' || actor === 'admin') && ADMIN_ROLE_RANK[target] < ADMIN_ROLE_RANK[actor];
}

export function canEnterAdminPanel(role: AdminRole) {
  return role === 'operator' || role === 'admin' || role === 'management' || role === 'superadmin';
}
