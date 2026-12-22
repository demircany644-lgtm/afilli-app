# Chapter and paragraph discussions

## Safe migration

`reader-interactions.sql` is an additive transaction. It creates only the paragraph
registry, comment-to-paragraph associations, chapter/paragraph likes, private
paragraph highlights, chapter applause, per-account book ratings, daily-deduplicated
chapter reads, short anti-spam counters and reader reports. The
separate `writer-book-copies.sql` adds an idempotency ledger for author-owned
manuscript copies. Neither migration rewrites existing users, books, manuscripts,
comments, likes, reads or sessions.

The existing `book-community.sql` discussion schema and moderation trigger are
prerequisites. New paragraph associations reference the anonymous thread nodes,
not removable comment bodies: deleting a parent cannot delete another reader's
replies or lose their paragraph.

Development reconciliation:

```sh
pnpm --filter @workspace/api-server exec tsx tools/apply-reader-interactions.ts
```

The runner refuses production. The existing development community reconciliation
also applies this additive migration before checking release readiness.

For the Replit-managed production database, use the **Publish** flow: it compares
the development and production schemas and applies the approved schema-only diff.
Keep **overwrite production data** disabled. Do not run this development SQL runner
against production, add startup/build-time DDL, copy development rows, or use a
force schema push. Review that the diff only adds the new tables and their
constraints/indexes, then verify existing-data counts after publishing. The API
release gate refuses to start if the discussion schema or its existing moderation
trigger is missing. No production migration is performed by this application.

## Behavior

- Each chapter and paragraph has an independent discussion and reversible like.
  Unique indexes prevent duplicate likes even across concurrent requests.
- Paragraph highlights are private to the signed-in account and follow the stable
  paragraph identity across mobile and web. A highlight cannot be added to changed
  text; the owner can remove one from its archived quotation.
- Chapter applause is reversible and counted once per account. Book ratings are
  one editable 1–5 score per account, with the public average and total count.
  Authors cannot rate their own books.
- A signed-in reader contributes at most one chapter read per chapter per day.
  Authors' own reads do not inflate public counts; the existing book-level read
  ledger remains separate.
- Copying is restricted to the source-book owner. The new draft gets a new book ID
  and fresh chapter IDs; it shares only verified owner media references, and reader
  interactions remain attached to the original.
- Unchanged, unambiguous text retains its discussion after insertions elsewhere.
  Changed or ambiguous duplicate passages keep their old discussion in an archive
  instead of assigning readers' writing to different text.
- Archived conversations remain readable/replyable. Owners can edit/delete their
  comments and revoke old likes; new root comments, new likes and new highlights
  require current text. Deleting a parent keeps its replies, without a visible
  deleted-parent card.
- Exact released-HTML hashes protect the client against attaching paragraph
  controls to a different publication. A mismatch prompts a safe reload without
  silently moving reading progress.
- Open reading/discussion screens refresh automatically every five seconds while
  focused and foregrounded. Mutations invalidate relevant discussion caches.
- Comment submissions preserve immutable retry IDs and actor/context-bound
  drafts, including when an in-flight editor is closed and reopened.
- Reports are private to the reporter's submission and administrators.
  Administration requires the current database-backed role. Hiding preserves
  comment content/replies but hides the full branch; decisions are audited.
- Writes are limited to 30 reader actions per minute per account and three
  identical action bodies per minute. Retrying a successful comment's existing
  request ID does not consume another action. Old anti-spam hashes are pruned
  when reader actions run; deleting a comment cannot reset these limits.

## Focused verification

```sh
pnpm --filter @workspace/api-server exec tsx tests/reader-interactions.mjs
pnpm --filter @workspace/api-server run test:writer-copy-local
pnpm --filter @workspace/api-server exec tsx tests/book-community.mjs
pnpm --filter @workspace/api-server exec tsx --test tests/release-schema.mjs
node artifacts/api-server/tests/book-community-local.mjs
node artifacts/api-server/tests/comment-owner-local.mjs
node --experimental-strip-types --test lib/reader-core/test/paragraphs.test.ts
pnpm --filter @workspace/api-server exec tsx tests/writer-format.mjs
```

Integration tests create only synthetic development accounts/books and remove
them in `finally`. Optional browser fixtures must be explicitly cleaned afterward.

## Physical-device paragraph discussion check

Run this checklist in a development Expo build on a real Android or iOS phone.
Use a disposable test author, reader, and published book; do not add test comments
to a real user's book.

1. Publish a chapter with at least three distinct paragraphs. Sign in as the
   reader, open that chapter, and wait until paragraph discussions finish loading.
2. Press and hold the middle paragraph without dragging. The “Paragraf yorumu”
   sheet should show “Bu kısma yorum yap”. Dismiss it, then repeat on a different
   paragraph and confirm the selection follows that paragraph.
3. Choose “Bu kısma yorum yap”. The discussion controls and thread should appear
   directly beneath the selected paragraph. Add a comment and confirm it appears
   in that thread, not in the neighboring paragraphs; check existing author,
   reply, and reaction controls.
4. In the author account, change the selected passage and republish the chapter.
   Back on the phone, reload the updated chapter after the stale-content notice.
   Confirm the previous discussion is in the archived-paragraph section with its
   original quotation, and the changed passage has no inherited comment or like.
5. Repeat on each supported mobile platform and record device, app build, and
   pass/fail result. Remove the disposable book and accounts when finished.

The API integration test above verifies paragraph identity and archival after an
edit. This checklist is the manual check for native long-press behavior and layout;
it must be completed on a phone because the workspace has no physical-device
gesture runner.
