// Poop Tycoon — światowa topka (Cloudflare Worker + D1).
//
// API:
//   GET  /api/health
//   POST /api/submit   { playerId, name, worlds: { classic|kawaii|christmas:
//                          { cash, golden, clicks } } }
//   GET  /api/top?world=classic&category=cash|golden|clicks&playerId=...
//
// Tabele tworzą się same przy pierwszym zapytaniu (CREATE TABLE IF NOT
// EXISTS), więc schema.sql nie jest obowiązkowym krokiem ręcznym.
// Baza D1 podpina się bindingiem o nazwie DB (patrz wrangler.toml).

import {
  WORLDS,
  CATEGORIES,
  SUBMIT_MIN_INTERVAL_MS,
  IP_SUBMIT_PER_MIN,
  IP_REQUESTS_PER_MIN,
  RateLimiter,
  validateSubmit,
  clampWorldScore,
  scoresIncrease,
} from "./logic.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS players (
     player_id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     last_submit_at INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE TABLE IF NOT EXISTS scores (
     player_id TEXT NOT NULL,
     world TEXT NOT NULL,
     cash REAL NOT NULL DEFAULT 0,
     golden INTEGER NOT NULL DEFAULT 0,
     clicks INTEGER NOT NULL DEFAULT 0,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (player_id, world)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_scores_cash ON scores (world, cash DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_scores_golden ON scores (world, golden DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_scores_clicks ON scores (world, clicks DESC)`,
];

let schemaReady = null; // Promise, współdzielony w obrębie izolatu

function ensureSchema(db) {
  if (!schemaReady) {
    schemaReady = db
      .batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)))
      .then(() => true)
      .catch((err) => {
        schemaReady = null; // następne zapytanie spróbuje jeszcze raz
        throw err;
      });
  }
  return schemaReady;
}

const ipLimiter = new RateLimiter(IP_REQUESTS_PER_MIN);
const ipSubmitLimiter = new RateLimiter(IP_SUBMIT_PER_MIN);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
  });
}

function fail(error, status = 400) {
  return json({ ok: false, error }, status);
}

async function handleSubmit(request, env) {
  const raw = await request.text();
  if (raw.length > 10_000) return fail("Zbyt duże dane.", 413);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail("Nieprawidłowy JSON.");
  }
  const valid = validateSubmit(body);
  if (!valid.ok) return fail(valid.error);
  const { playerId, name, worlds } = valid;

  const db = env.DB;
  await ensureSchema(db);
  const now = Date.now();

  const player = await db
    .prepare("SELECT player_id, name, last_submit_at FROM players WHERE player_id = ?")
    .bind(playerId)
    .first();
  const prevRows = await db
    .prepare("SELECT world, cash, golden, clicks, updated_at FROM scores WHERE player_id = ?")
    .bind(playerId)
    .all();
  const prevByWorld = {};
  for (const row of prevRows.results) prevByWorld[row.world] = row;

  // Anty-cheat: przytnij wzrost do sufitu zależnego od czasu.
  const nextByWorld = {};
  for (const [world, submitted] of Object.entries(worlds)) {
    const prev = prevByWorld[world] || null;
    const elapsedSeconds = prev ? (now - prev.updated_at) / 1000 : 0;
    nextByWorld[world] = clampWorldScore(prev, submitted, elapsedSeconds);
  }

  // Limit: wyniki można podnosić maks. raz na 60 s na gracza.
  // Sama zmiana nazwy (bez wzrostu wyników) przechodzi od razu.
  const lastSubmitAt = player ? player.last_submit_at : 0;
  const increases = scoresIncrease(prevByWorld, nextByWorld);
  if (increases && now - lastSubmitAt < SUBMIT_MIN_INTERVAL_MS) {
    return fail("Za częste wysyłanie wyników. Spróbuj za chwilę.", 429);
  }

  const statements = [
    db
      .prepare(
        `INSERT INTO players (player_id, name, created_at, updated_at, last_submit_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(player_id) DO UPDATE SET
           name = excluded.name,
           updated_at = excluded.updated_at,
           last_submit_at = excluded.last_submit_at`,
      )
      .bind(playerId, name, now, now, increases ? now : lastSubmitAt),
  ];
  for (const [world, score] of Object.entries(nextByWorld)) {
    statements.push(
      db
        .prepare(
          `INSERT INTO scores (player_id, world, cash, golden, clicks, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(player_id, world) DO UPDATE SET
             cash = excluded.cash,
             golden = excluded.golden,
             clicks = excluded.clicks,
             updated_at = excluded.updated_at`,
        )
        .bind(playerId, world, score.cash, score.golden, score.clicks, now),
    );
  }
  await db.batch(statements);
  return json({ ok: true });
}

async function handleTop(url, env) {
  const world = url.searchParams.get("world") || "classic";
  const category = url.searchParams.get("category") || "cash";
  const playerId = url.searchParams.get("playerId");
  if (!WORLDS.includes(world)) return fail("Nieznany świat.");
  if (!CATEGORIES.includes(category)) return fail("Nieznana kategoria.");

  const db = env.DB;
  await ensureSchema(db);

  // category pochodzi z białej listy powyżej, więc bezpiecznie wchodzi do SQL.
  const top = await db
    .prepare(
      `SELECT p.name AS name, s.${category} AS value
       FROM scores s JOIN players p ON p.player_id = s.player_id
       WHERE s.world = ? AND s.${category} > 0
       ORDER BY s.${category} DESC
       LIMIT 50`,
    )
    .bind(world)
    .all();
  const entries = top.results.map((row, i) => ({
    rank: i + 1,
    name: row.name,
    value: row.value,
  }));

  let me = null;
  if (playerId) {
    const mine = await db
      .prepare(
        `SELECT s.${category} AS value, p.name AS name
         FROM scores s JOIN players p ON p.player_id = s.player_id
         WHERE s.player_id = ? AND s.world = ?`,
      )
      .bind(playerId, world)
      .first();
    if (mine) {
      const better = await db
        .prepare(
          `SELECT COUNT(*) AS c FROM scores WHERE world = ? AND ${category} > ?`,
        )
        .bind(world, mine.value)
        .first();
      me = { rank: better.c + 1, value: mine.value, name: mine.name };
    }
  }
  return json({ ok: true, entries, me });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get("CF-Connecting-IP") || "local";
    const now = Date.now();

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (!ipLimiter.allow(ip, now)) {
      return fail("Zbyt wiele zapytań. Spróbuj za chwilę.", 429);
    }

    try {
      if (url.pathname === "/api/health" && request.method === "GET") {
        return json({ ok: true, service: "poop-tycoon-topka", db: Boolean(env.DB) });
      }
      if (url.pathname === "/" && request.method === "GET") {
        return json({ ok: true, service: "poop-tycoon-topka" });
      }
      if (url.pathname === "/api/submit") {
        if (request.method !== "POST") return fail("Metoda niedozwolona.", 405);
        if (!env.DB) return fail("Serwer nie ma podpiętej bazy D1 (binding DB).", 500);
        if (!ipSubmitLimiter.allow(ip, now)) {
          return fail("Zbyt wiele wysyłek z tego adresu. Spróbuj za chwilę.", 429);
        }
        return await handleSubmit(request, env);
      }
      if (url.pathname === "/api/top") {
        if (request.method !== "GET") return fail("Metoda niedozwolona.", 405);
        if (!env.DB) return fail("Serwer nie ma podpiętej bazy D1 (binding DB).", 500);
        return await handleTop(url, env);
      }
      return fail("Nie znaleziono.", 404);
    } catch (err) {
      console.error("topka error:", err && err.message);
      return fail("Błąd serwera. Spróbuj za chwilę.", 500);
    }
  },
};
