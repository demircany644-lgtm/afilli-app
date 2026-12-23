import type { PoolClient } from '@workspace/db';

type QuoteCardEventInput = {
  bulletinId: string;
  created: boolean;
  sourcePlatform: 'app' | 'web' | null | undefined;
  quoteCard: { chapterId: string; quote: string } | null;
};

export async function recordQuoteCardPostedEvent(
  client: Pick<PoolClient, 'query'>,
  input: QuoteCardEventInput,
): Promise<boolean> {
  if (input.created !== true || input.sourcePlatform !== 'app' || !input.quoteCard) return false;
  await client.query(
    `INSERT INTO analytics_events(event,source,bulletin_id)
     VALUES('quote_card_posted','app',$1)
     ON CONFLICT (event,bulletin_id) DO NOTHING`,
    [input.bulletinId],
  );
  return true;
}
