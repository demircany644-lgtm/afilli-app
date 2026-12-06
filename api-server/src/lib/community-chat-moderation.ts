import type { AdminRole } from '@workspace/api-zod';
import { canManageRole } from './role-policy';

const adminRoles = new Set<AdminRole>(['admin', 'management', 'superadmin']);

export function canKickCommunityChatUser(input: {
  actorRole: AdminRole | null;
  targetRole: AdminRole | null;
  isRoomOwner: boolean;
  isSelf: boolean;
  isPlatformOwner: boolean;
}) {
  const { actorRole, targetRole, isRoomOwner, isSelf, isPlatformOwner } = input;
  if (isSelf || isPlatformOwner || !targetRole) return false;
  if (actorRole && adminRoles.has(actorRole)) return canManageRole(actorRole, targetRole);
  return isRoomOwner && !adminRoles.has(targetRole);
}
