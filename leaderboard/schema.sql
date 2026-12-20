-- Poop Tycoon — światowa topka: schemat bazy D1.
-- UWAGA: nie trzeba wykonywać tego ręcznie. Worker sam tworzy tabele
-- przy pierwszym zapytaniu (CREATE TABLE IF NOT EXISTS).
-- Ten plik jest tylko do wglądu / ręcznego odtworzenia bazy
-- (panel Cloudflare → Storage & Databases → D1 → konsola SQL).

CREATE TABLE IF NOT EXISTS players (
  player_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_submit_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS scores (
  player_id TEXT NOT NULL,
  world TEXT NOT NULL,             -- classic | kawaii | christmas
  cash REAL NOT NULL DEFAULT 0,    -- łączna zarobiona kasa
  golden INTEGER NOT NULL DEFAULT 0, -- złote kupki
  clicks INTEGER NOT NULL DEFAULT 0, -- kliknięcia
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (player_id, world)
);

CREATE INDEX IF NOT EXISTS idx_scores_cash ON scores (world, cash DESC);
CREATE INDEX IF NOT EXISTS idx_scores_golden ON scores (world, golden DESC);
CREATE INDEX IF NOT EXISTS idx_scores_clicks ON scores (world, clicks DESC);
