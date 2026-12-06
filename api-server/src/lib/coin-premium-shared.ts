export const COIN_PREMIUM_PASS_PRICE = 700 as const;
export const COIN_PREMIUM_PASS_DURATION_DAYS = 30 as const;

export function coinPremiumActiveSql(userIdExpression: string) {
  return `EXISTS(SELECT 1 FROM coin_premium_passes cp WHERE cp.user_id=${userIdExpression}
    AND cp.status='active' AND cp.expires_at>now())`;
}
