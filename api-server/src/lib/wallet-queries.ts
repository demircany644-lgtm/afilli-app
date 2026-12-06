/** SQL fragment for the distinct, coin-purchased writer badges. */
export function purchasedWriterBadgesSql(userIdExpression: string) {
  return `coalesce((SELECT array_agg(replace(item_id,'writer_badge_','') ORDER BY item_id)
    FROM afilli_wallet_owned_items WHERE user_id=${userIdExpression}
      AND item_id IN ('writer_badge_writer','writer_badge_master','writer_badge_popular')),ARRAY[]::text[])`;
}
