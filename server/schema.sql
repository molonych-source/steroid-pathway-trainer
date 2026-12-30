-- Steroid Pathway Trainer study records (Cloudflare D1). Safe to run more than once.
-- A record is keyed by a random code. It holds no name, email address, account or IP address.

-- One row per study code: the game's progress record.
CREATE TABLE IF NOT EXISTS study_records (
  code       TEXT PRIMARY KEY,
  progress   TEXT NOT NULL DEFAULT '{}' CHECK (json_type(progress) = 'object'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;

-- One row per code, browser and calendar day: that browser's own running total of active seconds.
-- The server only ever raises a total, so a repeated or late report cannot double-count.
CREATE TABLE IF NOT EXISTS study_seconds (
  code    TEXT NOT NULL REFERENCES study_records (code) ON DELETE CASCADE,
  device  TEXT NOT NULL,
  day     TEXT NOT NULL,
  seconds INTEGER NOT NULL CHECK (seconds BETWEEN 0 AND 86400),
  PRIMARY KEY (code, device, day)
) WITHOUT ROWID;

-- For the study team: minutes per code, to join to the survey exports after both surveys close.
CREATE VIEW IF NOT EXISTS study_minutes AS
  SELECT r.code,
         r.created_at AS enrolled_at,
         COALESCE(SUM(s.seconds), 0) AS active_seconds,
         COALESCE(SUM(s.seconds), 0) / 60 AS active_minutes,
         COUNT(DISTINCT CASE WHEN s.seconds > 0 THEN s.day END) AS active_days,
         COUNT(DISTINCT s.device) AS devices
    FROM study_records r
    LEFT JOIN study_seconds s ON s.code = r.code
   GROUP BY r.code;
