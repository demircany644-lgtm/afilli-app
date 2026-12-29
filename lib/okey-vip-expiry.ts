const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

export function getOkeyVipExpiryWarningDate(
  isVip: boolean,
  vipExpiresAt: string | null,
  now = Date.now(),
): Date | null {
  if (!isVip || !vipExpiresAt) return null;

  const expiryDate = new Date(vipExpiresAt);
  const remainingMs = expiryDate.getTime() - now;
  if (!Number.isFinite(expiryDate.getTime()) || remainingMs <= 0 || remainingMs > THREE_DAYS_MS) {
    return null;
  }

  return expiryDate;
}
