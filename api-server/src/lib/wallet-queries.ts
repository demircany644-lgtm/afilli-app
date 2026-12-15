/** SQL fragment for the distinct, coin-purchased writer badges. */
export function purchasedWriterBadgesSql(userIdExpression: string) {
  return `coalesce((
    SELECT array_agg(DISTINCT badge ORDER BY badge)
    FROM (
      SELECT replace(item_id,'writer_badge_','') AS badge
      FROM afilli_wallet_owned_items
      WHERE user_id=${userIdExpression}
        AND item_id IN ('writer_badge_writer','writer_badge_master','writer_badge_popular')
      UNION ALL
      SELECT badge_key AS badge FROM profile_purchased_badges WHERE user_id=${userIdExpression}
    ) owned
  ),ARRAY[]::text[])`;
}
