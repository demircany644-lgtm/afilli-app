BEGIN;

ALTER TABLE authored_books
  ADD COLUMN IF NOT EXISTS book_type text NOT NULL DEFAULT 'normal';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'authored_books_type'
      AND conrelid = 'authored_books'::regclass
  ) THEN
    ALTER TABLE authored_books
      ADD CONSTRAINT authored_books_type CHECK (book_type IN ('normal', 'visual_story'));
  END IF;

  IF EXISTS (
    SELECT 1
    FROM visual_story_books stories
    JOIN authored_books books ON books.id = stories.id
    WHERE books.author_id <> stories.owner_id OR books.book_type <> 'visual_story'
  ) THEN
    RAISE EXCEPTION 'A Visual Story id conflicts with a different canonical book; no records were changed.';
  END IF;
END $$;

INSERT INTO authored_books (
  id, author_id, local_id, title, body, created_at, book_type, publication,
  published_at, moderation_hidden, published_data
)
SELECT
  stories.id,
  stories.owner_id,
  'visual-story:' || stories.id::text,
  stories.title,
  stories.description,
  stories.created_at,
  'visual_story',
  CASE WHEN stories.status = 'published' THEN 'published' ELSE 'draft' END,
  stories.published_at,
  stories.moderation_hidden,
  jsonb_build_object(
    'title', stories.title,
    'description', stories.description,
    'genres', to_jsonb(stories.categories),
    'ageRating', 'all',
    'language', 'Türkçe',
    'completion', 'ongoing'
  )
FROM visual_story_books stories
ON CONFLICT (id) DO UPDATE SET
  title = EXCLUDED.title,
  body = EXCLUDED.body,
  publication = EXCLUDED.publication,
  published_at = EXCLUDED.published_at,
  moderation_hidden = EXCLUDED.moderation_hidden,
  published_data = EXCLUDED.published_data,
  writer_updated_at = now()
WHERE authored_books.book_type = 'visual_story'
  AND authored_books.author_id = EXCLUDED.author_id;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'visual_story_books_canonical_book_fk'
      AND conrelid = 'visual_story_books'::regclass
  ) THEN
    ALTER TABLE visual_story_books
      ADD CONSTRAINT visual_story_books_canonical_book_fk
      FOREIGN KEY (id) REFERENCES authored_books(id) ON DELETE CASCADE;
  END IF;
END $$;

COMMIT;
