-- One row per (anime, episode) that has been notified, or is being notified right now.
-- The primary key is what prevents duplicate notifications.
CREATE TABLE IF NOT EXISTS notified_episodes (
  media_id    INTEGER NOT NULL,
  episode     INTEGER NOT NULL,
  airing_at   INTEGER NOT NULL,
  notified_at INTEGER NOT NULL,
  PRIMARY KEY (media_id, episode)
);
CREATE INDEX IF NOT EXISTS idx_notified_airing_at ON notified_episodes (airing_at);
