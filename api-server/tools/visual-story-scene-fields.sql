BEGIN;

ALTER TABLE visual_story_scenes
  ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';

ALTER TABLE visual_story_scenes
  DROP CONSTRAINT IF EXISTS visual_story_scenes_body_length;
ALTER TABLE visual_story_scenes
  DROP CONSTRAINT IF EXISTS visual_story_scenes_body_length_v2;

ALTER TABLE visual_story_scenes
  ADD CONSTRAINT visual_story_scenes_body_length_v2 CHECK (length(body) <= 20000);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'visual_story_scenes_title_length'
      AND conrelid = 'visual_story_scenes'::regclass
  ) THEN
    ALTER TABLE visual_story_scenes
      ADD CONSTRAINT visual_story_scenes_title_length CHECK (length(title) <= 120);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'visual_story_scenes_description_length'
      AND conrelid = 'visual_story_scenes'::regclass
  ) THEN
    ALTER TABLE visual_story_scenes
      ADD CONSTRAINT visual_story_scenes_description_length CHECK (length(description) <= 500);
  END IF;
END $$;

COMMIT;
