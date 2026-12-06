/** Old cached catalog cards have no approval deadline and must never be recommendations. */
export function selectCurrentRecommendations<T extends { recommendationExpiresAt?: string }>(
  books: readonly T[] | undefined, verified: boolean, now = Date.now(),
): T[] {
  if (!verified) return [];
  return (books ?? []).filter(book => !!book.recommendationExpiresAt
    && new Date(book.recommendationExpiresAt).getTime() > now);
}
