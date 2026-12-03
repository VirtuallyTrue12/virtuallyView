import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DATA_DIR } from '../lib/paths.js';

/**
 * Single shared SQLite handle for server-owned state: watch progress, the
 * request ledger, server settings, cast cache, and artist cover choices.
 * Everything here lives server-side so every device sees the same data.
 *
 * Uses Node's built-in `node:sqlite` (DatabaseSync) so there is no native
 * addon to compile in container images or on odd filesystem paths.
 */
let _db: DatabaseSync | null = null;

// Set while a restored database is waiting for the restart that loads it: anything still holding the old
// state in memory (the request ledger, settings) would otherwise write it straight back over the restore.
let frozen = false;

function open(): DatabaseSync {
  if (_db) return _db;
  if (frozen) throw new Error('The server is restarting after a restore.');
  // Tests inject a throwaway directory so the ledger, caches and settings
  // never bleed between suites or into a live data dir.
  const dataDir = process.env.VV_DATA_DIR
    ? resolve(process.env.VV_DATA_DIR)
    : DATA_DIR;
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(resolve(dataDir, 'app.sqlite'));
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS watch_progress (
      user_id TEXT NOT NULL DEFAULT 'shared',
      media_type TEXT NOT NULL,
      media_id TEXT NOT NULL,
      position_seconds REAL NOT NULL DEFAULT 0,
      duration_seconds REAL NOT NULL DEFAULT 0,
      percent REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, media_type, media_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      audience_user TEXT,
      audience_role TEXT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      link TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    -- Scheduled recordings from the Live TV guide, and the series rules that add more of them.
    CREATE TABLE IF NOT EXISTS rec_schedule (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      title TEXT NOT NULL,
      sub TEXT,
      prog_start INTEGER NOT NULL,
      prog_stop INTEGER NOT NULL,
      series_id TEXT,
      state TEXT NOT NULL DEFAULT 'scheduled',
      message TEXT,
      recording_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rec_series (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      channel_id TEXT,
      channel TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_reads (
      user_id TEXT NOT NULL,
      notification_id INTEGER NOT NULL,
      PRIMARY KEY (user_id, notification_id)
    );

    CREATE TABLE IF NOT EXISTS user_flags (
      user_id TEXT NOT NULL,
      media_type TEXT NOT NULL,
      media_id TEXT NOT NULL,
      favorite INTEGER NOT NULL DEFAULT 0,
      watched INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, media_type, media_id)
    );

    CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS server_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cast_cache (
      media_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS music_video_jobs (
      hash TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'Concerts',
      artist_id INTEGER,
      artist_name TEXT,
      message TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS concert_movies (
      movie_id TEXT PRIMARY KEY,
      artist_id INTEGER,
      artist_name TEXT,
      checked_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS download_doctor (
      key TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      first_seen TEXT NOT NULL,
      gave_up INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS download_fixes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title_key TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS download_rejected (
      title_key TEXT NOT NULL,
      release_key TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (title_key, release_key)
    );

    CREATE TABLE IF NOT EXISTS live_recent (
      user_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      name TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (user_id, channel_id)
    );

    CREATE TABLE IF NOT EXISTS radio_stations (
      user_id TEXT NOT NULL,
      station_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (user_id, station_id, kind)
    );

    -- What was watched in the Videos section (Invidious). Kept only on this server, never sent anywhere.
    CREATE TABLE IF NOT EXISTS video_history (
      user_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (user_id, video_id)
    );

    -- Videos section, per person: channels they follow, and their Watch later and Saved (downloaded) lists.
    CREATE TABLE IF NOT EXISTS video_subscriptions (
      user_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (user_id, channel_id)
    );
    CREATE TABLE IF NOT EXISTS video_lists (
      user_id TEXT NOT NULL,
      list TEXT NOT NULL,
      video_id TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (user_id, list, video_id)
    );

    CREATE TABLE IF NOT EXISTS live_health (
      channel_id TEXT PRIMARY KEY,
      ok INTEGER NOT NULL,
      checked_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS photo_albums (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      paths TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      actor TEXT NOT NULL,
      area TEXT NOT NULL,
      summary TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS artist_member_edits (
      artist_id TEXT NOT NULL,
      name TEXT NOT NULL,
      action TEXT NOT NULL,
      role TEXT,
      years TEXT,
      current INTEGER,
      photo TEXT,
      PRIMARY KEY (artist_id, name)
    );

    CREATE TABLE IF NOT EXISTS artist_covers (
      artist_id TEXT PRIMARY KEY,
      covers TEXT NOT NULL,
      chosen TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS web_cover_cache (
      query TEXT PRIMARY KEY,
      cover TEXT,
      fetched_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS playlists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      tracks TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS series_last (
      user_id TEXT NOT NULL,
      series_id TEXT NOT NULL,
      episode_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, series_id)
    );

    -- Shows and albums that arrived in the library ("New for You" reads this; kind is 'episode' or 'album').
    CREATE TABLE IF NOT EXISTS new_arrivals (
      arrival_key TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      media_id TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      arrived_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS new_arrivals_arrived ON new_arrivals (arrived_at);
    -- Each viewer's home page: which rails they hid and where the others sit.
    CREATE TABLE IF NOT EXISTS home_layout (
      user_id TEXT NOT NULL,
      rail_id TEXT NOT NULL,
      hidden INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, rail_id)
    );

    -- One row per song that counted as played (30 seconds in, or to the end). Feeds mixes and Year in Review.
    CREATE TABLE IF NOT EXISTS music_plays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      track_id TEXT NOT NULL,
      artist_id TEXT,
      album_id TEXT,
      title TEXT NOT NULL,
      artist TEXT NOT NULL DEFAULT '',
      genre TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      played_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS music_plays_user_time ON music_plays (user_id, played_at);

    -- Films and episodes this viewer finished. Feeds Year in Review (series_id is set for episodes).
    CREATE TABLE IF NOT EXISTS watch_finished (
      user_id TEXT NOT NULL,
      media_type TEXT NOT NULL,
      media_id TEXT NOT NULL,
      series_id TEXT,
      finished_at TEXT NOT NULL,
      PRIMARY KEY (user_id, media_type, media_id)
    );

    CREATE INDEX IF NOT EXISTS watch_finished_user_time ON watch_finished (user_id, finished_at);
    CREATE INDEX IF NOT EXISTS video_history_user_time ON video_history (user_id, at);

    -- Seasons of a show that were fetched because someone reached the end of the one before (once per season).
    CREATE TABLE IF NOT EXISTS next_season_done (
      series_id TEXT NOT NULL,
      season INTEGER NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (series_id, season)
    );

    -- MusicBrainz credits per release, so each album is asked for once.
    CREATE TABLE IF NOT EXISTS musicbrainz_credits (
      release_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );

    -- Skip intro / skip credits times found by the background detector, per file (size and mtime spot a replaced file).
    CREATE TABLE IF NOT EXISTS media_segments (
      file_path TEXT PRIMARY KEY,
      file_size INTEGER NOT NULL,
      file_mtime REAL NOT NULL,
      intro_checked INTEGER NOT NULL DEFAULT 0,
      intro_start REAL,
      intro_end REAL,
      credits_checked INTEGER NOT NULL DEFAULT 0,
      credits_start REAL
    );

    -- Lyrics translations per track and language.
    CREATE TABLE IF NOT EXISTS lyrics_translations (
      cache_key TEXT PRIMARY KEY,
      lines TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Discover: shows worth suggesting, crawled slowly from TVmaze (see services/discover-tvmaze.ts).
    CREATE TABLE IF NOT EXISTS discover_tv_pool (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      year INTEGER,
      genres TEXT NOT NULL DEFAULT '[]',
      language TEXT,
      network TEXT,
      type TEXT,
      rating REAL,
      weight INTEGER NOT NULL DEFAULT 0,
      poster TEXT,
      tvdb INTEGER,
      imdb TEXT
    );
    -- Release radar: one profile's list for one week (see services/release-radar.ts).
    CREATE TABLE IF NOT EXISTS release_radar (
      user_id TEXT PRIMARY KEY,
      week TEXT NOT NULL,
      items TEXT NOT NULL DEFAULT '[]'
    );
    -- Tune my suggestions: one profile's three sliders, each -1 to 1 (see services/taste-tuning.ts).
    CREATE TABLE IF NOT EXISTS taste_tuning (
      user_id TEXT PRIMARY KEY,
      era REAL NOT NULL DEFAULT 0,
      region REAL NOT NULL DEFAULT 0,
      gems REAL NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS discover_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    -- Titles a profile said "not interested" in. meta holds what the taste needs (genres, decade, ...).
    CREATE TABLE IF NOT EXISTS discover_dismissed (
      user_id TEXT NOT NULL,
      media_key TEXT NOT NULL,
      meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, media_key)
    );
    -- My list: titles a profile saved to be requested when they come out (see services/watchlist.ts). Dates are what the source knew.
    CREATE TABLE IF NOT EXISTS watchlist (
      user_id TEXT NOT NULL,
      media_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      year INTEGER,
      poster TEXT,
      provider_id TEXT,
      release TEXT NOT NULL DEFAULT '{}',
      premiere TEXT,
      meta TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, media_key)
    );
    -- Premieres of the next weeks (episode 1 of a season), read from TVmaze's schedule.
    CREATE TABLE IF NOT EXISTS discover_tv_upcoming (
      show_id INTEGER NOT NULL,
      season INTEGER NOT NULL,
      airdate TEXT NOT NULL,
      show TEXT NOT NULL,
      PRIMARY KEY (show_id, season)
    );
  `);
  // Older databases kept one shared progress table; move it to per-user rows
  // (existing rows become 'shared' and stay visible until a user has their own).
  const cols = db.prepare('PRAGMA table_info(watch_progress)').all() as Array<{ name: string }>;
  if (!cols.some(c => c.name === 'user_id')) {
    db.exec(`
      ALTER TABLE watch_progress RENAME TO watch_progress_legacy;
      CREATE TABLE watch_progress (
        user_id TEXT NOT NULL DEFAULT 'shared',
        media_type TEXT NOT NULL,
        media_id TEXT NOT NULL,
        position_seconds REAL NOT NULL DEFAULT 0,
        duration_seconds REAL NOT NULL DEFAULT 0,
        percent REAL NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, media_type, media_id)
      );
      INSERT INTO watch_progress (user_id, media_type, media_id, position_seconds, duration_seconds, percent, updated_at)
        SELECT 'shared', media_type, media_id, position_seconds, duration_seconds, percent, updated_at FROM watch_progress_legacy;
      DROP TABLE watch_progress_legacy;
    `);
  }
  if (!(db.prepare('PRAGMA table_info(watch_progress)').all() as Array<{ name: string }>).some(c => c.name === 'context')) {
    db.exec('ALTER TABLE watch_progress ADD COLUMN context TEXT');
  }
  // Where each video was left, for Continue watching in the Videos section.
  if (!(db.prepare('PRAGMA table_info(video_history)').all() as Array<{ name: string }>).some(c => c.name === 'position')) {
    db.exec('ALTER TABLE video_history ADD COLUMN position REAL NOT NULL DEFAULT 0; ALTER TABLE video_history ADD COLUMN duration REAL NOT NULL DEFAULT 0;');
  }
  // Thumbs up / down on a title (1, -1, or 0 for none), kept on the user's flags row.
  if (!(db.prepare('PRAGMA table_info(user_flags)').all() as Array<{ name: string }>).some(c => c.name === 'thumb')) {
    db.exec('ALTER TABLE user_flags ADD COLUMN thumb INTEGER NOT NULL DEFAULT 0');
  }
  _db = db;
  return db;
}

/** Close the shared handle (used before restoring a backup over the database file). */
export function closeDb(freeze = false): void {
  if (_db) { try { _db.close(); } catch { /* already closed */ } _db = null; }
  frozen = freeze;
}

export function db(): DatabaseSync {
  return open();
}

export function get<T = unknown>(sql: string, ...params: SQLInputValue[]): T | undefined {
  return open().prepare(sql).get(...params) as T | undefined;
}

export function all<T = unknown>(sql: string, ...params: SQLInputValue[]): T[] {
  return open().prepare(sql).all(...params) as T[];
}

export function run(sql: string, ...params: SQLInputValue[]): { changes: number | bigint; lastInsertRowid: number | bigint } {
  return open().prepare(sql).run(...params);
}

/**
 * Sequential transaction wrapper. node:sqlite manages a single connection, so
 * a BEGIN/COMMIT pair with rollback on error mirrors the better-sqlite3
 * transaction helper without needing a native addon.
 */
export function transaction<T>(fn: () => T): T {
  const connection = open();
  connection.exec('BEGIN;');
  try {
    const result = fn();
    connection.exec('COMMIT;');
    return result;
  } catch (error) {
    try { connection.exec('ROLLBACK;'); } catch { /* connection may be gone */ }
    throw error;
  }
}