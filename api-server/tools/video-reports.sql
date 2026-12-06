ALTER TABLE videos
  ADD COLUMN IF NOT EXISTS deleted_by text REFERENCES community_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS moderation_hidden boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS moderation_hidden_at timestamptz,
  ADD COLUMN IF NOT EXISTS moderation_hidden_by text REFERENCES community_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS moderation_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='videos_hidden_timestamp' AND conrelid='videos'::regclass
  ) THEN
    ALTER TABLE videos ADD CONSTRAINT videos_hidden_timestamp
      CHECK (NOT moderation_hidden OR moderation_hidden_at IS NOT NULL);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS video_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id uuid NOT NULL REFERENCES videos(id) ON DELETE RESTRICT,
  reporter_id text REFERENCES community_users(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (reason IN ('spam','harassment','sexual_content','violence','copyright','other')),
  details text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','dismissed','hidden')),
  duplicate_count integer NOT NULL DEFAULT 0 CHECK (duplicate_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by text REFERENCES community_users(id) ON DELETE SET NULL,
  decision_reason text,
  CONSTRAINT video_reports_video_reporter_once UNIQUE (video_id,reporter_id)
);
CREATE INDEX IF NOT EXISTS video_reports_status_order ON video_reports(status,created_at,id);

CREATE TABLE IF NOT EXISTS video_moderation_audit (
  id bigserial PRIMARY KEY,
  video_id uuid NOT NULL,
  report_id uuid,
  actor_id text REFERENCES community_users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('report_submitted','report_duplicate','report_dismissed','video_hidden','video_deleted')),
  reason text NOT NULL,
  changes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS video_moderation_audit_video_order ON video_moderation_audit(video_id,created_at,id);
