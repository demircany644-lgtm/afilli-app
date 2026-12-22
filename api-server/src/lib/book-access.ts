// Legacy books explicitly shared before the writer existed remain visible.
// A bulletin can never make a new private manuscript public.
export function publicBook(alias = 'b') {
  return `(${alias}.deleted_at IS NULL AND NOT ${alias}.moderation_hidden AND ${alias}.admin_removed_at IS NULL
    AND (${alias}.removal_scheduled_at IS NULL OR ${alias}.removal_scheduled_at > clock_timestamp())
    AND (${alias}.publication='published' OR (${alias}.writer_data IS NULL AND EXISTS(SELECT 1 FROM bulletins legacy_share WHERE legacy_share.book_id=${alias}.id AND NOT legacy_share.moderation_hidden))))`;
}
