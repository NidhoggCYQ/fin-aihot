-- 002_v33_notes_calendar.sql: v3.3 事件收藏/复盘笔记 + 跨市场财经日历

CREATE TABLE IF NOT EXISTS event_notes (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  starred INTEGER NOT NULL DEFAULT 0,
  verdict TEXT NOT NULL DEFAULT '' CHECK (verdict IN ('', 'bullish', 'bearish', 'watch', 'verified_hit', 'verified_miss')),
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_event_notes_starred ON event_notes(starred, updated_at DESC);

CREATE TABLE IF NOT EXISTS calendar_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  event_date TEXT NOT NULL, -- YYYY-MM-DD
  event_time TEXT NOT NULL DEFAULT '',
  market TEXT NOT NULL DEFAULT 'CN', -- CN | HK | US | GLOBAL
  category TEXT NOT NULL DEFAULT 'macro' CHECK (category IN ('macro', 'policy', 'earnings', 'market', 'custom')),
  importance INTEGER NOT NULL DEFAULT 2 CHECK (importance BETWEEN 1 AND 3),
  summary TEXT NOT NULL DEFAULT '',
  entity_id TEXT,
  is_custom INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_calendar_items_date ON calendar_items(event_date ASC, importance DESC);
