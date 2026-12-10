-- 001_init.sql: 金融 AI HOT 核心表结构（事件聚类 + 逐字证据链 + 多市场实体 + 盘前简报）

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  market TEXT NOT NULL DEFAULT 'CN', -- CN | GLOBAL | HK | US
  tier INTEGER NOT NULL CHECK (tier BETWEEN 1 AND 4), -- 1官方披露 2权威媒体 3快讯 4社区
  kind TEXT NOT NULL, -- announcement | policy | flash | media | rss
  access_level TEXT NOT NULL DEFAULT 'A', -- A官方开放 B公开网页 C需授权
  url TEXT NOT NULL,
  rate_ms INTEGER NOT NULL DEFAULT 3000,
  enabled INTEGER NOT NULL DEFAULT 1,
  cursor_json TEXT NOT NULL DEFAULT '{}',
  compliance_note TEXT NOT NULL DEFAULT '',
  last_run_at TEXT,
  last_status TEXT DEFAULT 'idle',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fetch_runs (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'error')),
  fetched_count INTEGER NOT NULL DEFAULT 0,
  new_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id),
  external_id TEXT,
  url TEXT NOT NULL,
  url_norm TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  summary_raw TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  time_quality TEXT NOT NULL DEFAULT 'declared' CHECK (time_quality IN ('declared', 'fetched')),
  market TEXT NOT NULL DEFAULT 'CN',
  tier INTEGER NOT NULL CHECK (tier BETWEEN 1 AND 4),
  content_level TEXT NOT NULL DEFAULT 'full' CHECK (content_level IN ('full', 'excerpt', 'meta')),
  text_path TEXT,
  text_sha1 TEXT,
  text_len INTEGER NOT NULL DEFAULT 0,
  dup_group TEXT,
  is_canonical INTEGER NOT NULL DEFAULT 1,
  simhash TEXT,
  screen_score REAL,
  screen_label TEXT,
  embedding BLOB,
  stage TEXT NOT NULL DEFAULT 'collected',
  stage_ver INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_documents_pub ON documents(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_documents_dup ON documents(dup_group);
CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_src_ext ON documents(source_id, external_id) WHERE external_id IS NOT NULL;

CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
  doc_id UNINDEXED,
  title,
  body,
  tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('company', 'sector', 'policy_org', 'macro', 'index')),
  market TEXT NOT NULL DEFAULT 'CN', -- CN | HK | US | GLOBAL
  name TEXT NOT NULL,
  code TEXT,
  industry TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'hidden')),
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entities_code ON entities(code) WHERE code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_entities_kind ON entities(kind, market);

CREATE TABLE IF NOT EXISTS entity_aliases (
  entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'short', -- short | full | code | en | former
  PRIMARY KEY (entity_id, alias)
);

CREATE INDEX IF NOT EXISTS idx_entity_aliases_alias ON entity_aliases(alias);

CREATE TABLE IF NOT EXISTS entity_relations (
  src_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  dst_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  rel_type TEXT NOT NULL, -- upstream | downstream | competitor | belongs_to
  note TEXT NOT NULL DEFAULT '',
  confirmed INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (src_id, dst_id, rel_type)
);

CREATE TABLE IF NOT EXISTS mentions (
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  matched_text TEXT NOT NULL,
  start_offset INTEGER NOT NULL DEFAULT 0,
  end_offset INTEGER NOT NULL DEFAULT 0,
  role TEXT NOT NULL DEFAULT 'subject' CHECK (role IN ('subject', 'related', 'mentioned')),
  confidence REAL NOT NULL DEFAULT 1.0,
  method TEXT NOT NULL DEFAULT 'dict', -- dict | llm
  PRIMARY KEY (doc_id, entity_id, start_offset)
);

CREATE INDEX IF NOT EXISTS idx_mentions_entity ON mentions(entity_id, doc_id);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  locked_title INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL DEFAULT 'other_corporate',
  market TEXT NOT NULL DEFAULT 'CN',
  occurred_at TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_update_at TEXT NOT NULL,
  doc_count INTEGER NOT NULL DEFAULT 1,
  source_count INTEGER NOT NULL DEFAULT 1,
  top_tier INTEGER NOT NULL DEFAULT 3,
  centroid BLOB,
  importance REAL NOT NULL DEFAULT 0.5,
  hot_score REAL NOT NULL DEFAULT 50.0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cooled', 'needs_review', 'merged', 'hidden')),
  merged_into TEXT,
  understand_ver INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_events_status_time ON events(status, last_update_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_hot ON events(status, hot_score DESC);

CREATE TABLE IF NOT EXISTS event_documents (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  score REAL NOT NULL DEFAULT 1.0,
  added_by TEXT NOT NULL DEFAULT 'auto', -- auto | manual
  added_at TEXT NOT NULL,
  PRIMARY KEY (event_id, doc_id)
);

CREATE TABLE IF NOT EXISTS cluster_overrides (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('merge', 'split', 'pin')),
  doc_id TEXT,
  from_event_id TEXT,
  to_event_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('fact', 'judgement', 'rationale')),
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'partial', 'rejected', 'edited')),
  numbers_json TEXT NOT NULL DEFAULT '[]',
  prompt_ver TEXT NOT NULL DEFAULT 'v1',
  model TEXT NOT NULL DEFAULT 'rule',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_claims_event ON claims(event_id, status);

CREATE TABLE IF NOT EXISTS evidence (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  quote TEXT NOT NULL,
  start_offset INTEGER NOT NULL DEFAULT -1,
  end_offset INTEGER NOT NULL DEFAULT -1,
  text_sha1 TEXT,
  match_type TEXT NOT NULL CHECK (match_type IN ('exact', 'fuzzy', 'failed')),
  supports TEXT NOT NULL DEFAULT 'unknown' CHECK (supports IN ('yes', 'partial', 'no', 'unknown')),
  checked_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_evidence_claim ON evidence(claim_id);

CREATE TABLE IF NOT EXISTS impacts (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('positive', 'negative', 'neutral', 'uncertain')),
  horizon TEXT NOT NULL CHECK (horizon IN ('intraday', 'short', 'mid')),
  channel TEXT NOT NULL DEFAULT 'direct' CHECK (channel IN ('direct', 'indirect')),
  hop INTEGER NOT NULL DEFAULT 0,
  confidence TEXT NOT NULL DEFAULT 'mid' CHECK (confidence IN ('high', 'mid', 'low')),
  rationale_claim_id TEXT REFERENCES claims(id),
  prior_conflict INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_impacts_entity ON impacts(entity_id, event_id);

CREATE TABLE IF NOT EXISTS watch_lists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watch_items (
  list_id TEXT NOT NULL REFERENCES watch_lists(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  weight REAL NOT NULL DEFAULT 1.0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (list_id, entity_id)
);

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('brief', 'post', 'edu_card')),
  title TEXT NOT NULL,
  edition_date TEXT NOT NULL,
  cutoff_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'verified', 'published')),
  doc_json TEXT NOT NULL DEFAULT '[]',
  markdown TEXT NOT NULL DEFAULT '',
  stats_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS draft_sentences (
  draft_id TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  block_id TEXT NOT NULL,
  text TEXT NOT NULL,
  claim_ids_json TEXT NOT NULL DEFAULT '[]',
  check_status TEXT NOT NULL DEFAULT 'ok' CHECK (check_status IN ('ok', 'unsupported', 'number_mismatch', 'banned_word', 'edited_unverified')),
  check_detail TEXT NOT NULL DEFAULT '',
  reviewed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (draft_id, seq)
);

CREATE TABLE IF NOT EXISTS model_calls (
  id TEXT PRIMARY KEY,
  stage TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS review_queue (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('low_conf_cluster', 'rejected_claim', 'community_only')),
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
