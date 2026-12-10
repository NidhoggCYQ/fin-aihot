import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * Generate prefixed short IDs (e.g., d_x8k2m9p1, ev_a3b7c9d2).
 */
export function newId(prefix) {
  const rand = crypto.randomBytes(5).toString('hex');
  return `${prefix}_${rand}`;
}

export function nowIso() {
  return new Date().toISOString();
}

/**
 * Open SQLite database with WAL mode and run pending versioned migrations.
 */
export function openStore(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  const applied = migrate(db);

  return {
    db,
    dbPath,
    appliedMigrations: applied,
    close() {
      db.close();
    },
    getSetting(key, fallback = null) {
      const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key);
      if (!row) return fallback;
      try {
        return JSON.parse(row.value_json);
      } catch {
        return fallback;
      }
    },
    setSetting(key, value) {
      const ts = nowIso();
      db.prepare(`
        INSERT INTO settings (key, value_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
      `).run(key, JSON.stringify(value), ts);
    }
  };
}

export function migrate(db) {
  const versionRow = db.prepare('PRAGMA user_version').get();
  let currentVersion = Number(versionRow?.user_version ?? 0);

  if (!fs.existsSync(MIGRATIONS_DIR)) return [];
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();

  const applied = [];
  for (const file of files) {
    const ver = Number(file.slice(0, 3));
    if (ver <= currentVersion) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    db.exec('BEGIN;');
    try {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${ver};`);
      db.exec('COMMIT;');
      currentVersion = ver;
      applied.push(file);
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }
  return applied;
}
