import { Router } from 'express';
import { fail, route } from '../lib/community';
import {
  GitHubActionsOidcUnavailableError,
  verifyGitHubActionsToken,
} from '../lib/github-actions-oidc';
import {
  MAX_WRITER_BOOK_PURGE_BATCH,
  WRITER_BOOK_RETENTION_DAYS,
  purgeExpiredWriterBooks,
} from '../lib/writer-book-retention';

const router = Router();

router.post('/internal/maintenance/writer-book-deletions', route(async (req, res) => {
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(
    req.header('Authorization') ?? '',
  );
  if (!match) return fail(401, 'Zamanlanmış temizleme yetkisi gerekli.');
  try { await verifyGitHubActionsToken(match[1]); }
  catch (error) {
    if (error instanceof GitHubActionsOidcUnavailableError) {
      return fail(503, 'GitHub kimlik doğrulaması geçici olarak kullanılamıyor.');
    }
    return fail(401, 'Zamanlanmış temizleme yetkisi geçersiz.');
  }

  const result = await purgeExpiredWriterBooks(MAX_WRITER_BOOK_PURGE_BATCH);
  res.json({ ...result, retentionDays: WRITER_BOOK_RETENTION_DAYS, batchLimit: MAX_WRITER_BOOK_PURGE_BATCH });
}));

export default router;
