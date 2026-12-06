CREATE TABLE IF NOT EXISTS video_views (
  video_id uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  viewer_id text NOT NULL REFERENCES community_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT video_views_once PRIMARY KEY (video_id, viewer_id)
);

CREATE INDEX IF NOT EXISTS video_views_viewer_order
  ON video_views(viewer_id, created_at);
