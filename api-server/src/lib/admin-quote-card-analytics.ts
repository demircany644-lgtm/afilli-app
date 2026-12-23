import { pool } from '@workspace/db';
import type { AdminQuoteCardAnalytics } from '@workspace/api-zod';

export type QuoteCardAnalyticsDays = 7 | 30 | 90;

export async function getAdminQuoteCardAnalytics(
  days: QuoteCardAnalyticsDays,
  database: typeof pool = pool,
  now = new Date(),
): Promise<AdminQuoteCardAnalytics> {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - days + 1);
  const from = start.toISOString().slice(0, 10);
  const through = end.toISOString().slice(0, 10);

  const result = await database.query<{ date: string; posts: number }>(
    `SELECT to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS date,
        count(*)::int AS posts
      FROM analytics_events
      WHERE event=$3 AND source=$4
        AND created_at >= ($1::date::timestamp AT TIME ZONE 'UTC')
        AND created_at < (($2::date + 1)::timestamp AT TIME ZONE 'UTC')
      GROUP BY (created_at AT TIME ZONE 'UTC')::date
      ORDER BY (created_at AT TIME ZONE 'UTC')::date`,
    [from, through, 'quote_card_posted', 'app'],
  );
  const postsByDay = new Map(result.rows.map((row) => [row.date, row.posts]));
  const daily: AdminQuoteCardAnalytics['daily'] = Array.from({ length: days }, (_, index) => {
    const date = new Date(start);
    date.setUTCDate(start.getUTCDate() + index);
    const key = date.toISOString().slice(0, 10);
    return { date: key, posts: postsByDay.get(key) ?? 0 };
  });

  return {
    days,
    from,
    through,
    totalPosts: daily.reduce((total, day) => total + day.posts, 0),
    daily,
  };
}
