// Testy topki Poop Tycoon. Uruchomienie z głównego katalogu repo:
//   node --test leaderboard/test/topka.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateSubmit,
  sanitizeName,
  containsProfanity,
  clampWorldScore,
  RateLimiter,
} from "../src/logic.js";
import worker from "../src/index.js";

const ID = "gracz-testowy-1234"; // 18 znaków

// ---------- walidacja ----------

test("poprawny submit przechodzi, podzbiór światów też", () => {
  const r = validateSubmit({
    playerId: ID,
    name: "  Kupa   Mistrz ",
    worlds: { classic: { cash: 123.5, golden: 4, clicks: 567 } },
  });
  assert.equal(r.ok, true);
  assert.equal(r.name, "Kupa Mistrz");
  assert.deepEqual(r.worlds.classic, { cash: 123.5, golden: 4, clicks: 567 });
});

test("zły playerId odrzucony", () => {
  for (const playerId of ["krotki", "ma spacje i jest dlugi!!", "", 123, null]) {
    const r = validateSubmit({ playerId, name: "Ab", worlds: { classic: { cash: 1 } } });
    assert.equal(r.ok, false, String(playerId));
  }
});

test("ujemne, NaN, nieskończone i absurdalne wartości odrzucone", () => {
  const base = { playerId: ID, name: "Ab" };
  for (const cash of [-1, NaN, Infinity, 1e200, "dużo"]) {
    const r = validateSubmit({ ...base, worlds: { classic: { cash } } });
    assert.equal(r.ok, false, String(cash));
  }
  assert.equal(validateSubmit({ ...base, worlds: {} }).ok, false);
  assert.equal(validateSubmit({ ...base, worlds: { nieznany: { cash: 1 } } }).ok, false);
  assert.equal(validateSubmit(null).ok, false);
});

test("nazwa: długość, znaki sterujące, wulgaryzmy PL/EN i leet", () => {
  assert.equal(sanitizeName("A").ok, false);
  assert.equal(sanitizeName("x".repeat(21)).ok, false);
  assert.equal(sanitizeName("Do\u0007bry").name, "Dobry");
  for (const bad of ["kurwa123", "K.U.R.W.4", "chujek", "xXfuckXx", "p13rdol", "skurwysyn"]) {
    assert.equal(containsProfanity(bad), true, bad);
    assert.equal(sanitizeName(bad).ok, false, bad);
  }
  for (const good of ["Asuka", "Kupka", "Mistrz Kupy", "Grape", "Torpedo"]) {
    assert.equal(containsProfanity(good), false, good);
  }
});

// ---------- anty-cheat ----------

test("pierwsza synchronizacja przyjmuje istniejący dorobek", () => {
  const s = clampWorldScore(null, { cash: 5e30, golden: 12345, clicks: 9e6 }, 0);
  assert.deepEqual(s, { cash: 5e30, golden: 12345, clicks: 9e6 });
  const capped = clampWorldScore(null, { cash: 1e200, golden: 1e12, clicks: 1e12 }, 0);
  assert.equal(capped.golden, 1e9);
  assert.equal(capped.clicks, 1e9);
});

test("wyniki tylko rosną — cofanie ignorowane", () => {
  const prev = { cash: 1000, golden: 10, clicks: 500 };
  const s = clampWorldScore(prev, { cash: 10, golden: 0, clicks: 0 }, 3600);
  assert.deepEqual(s, prev);
});

test("niemożliwy skok kliknięć przycięty do 20/s + zapas", () => {
  const prev = { cash: 0, golden: 0, clicks: 100 };
  const s = clampWorldScore(prev, { cash: 0, golden: 0, clicks: 1e9 }, 60);
  assert.equal(s.clicks, 100 + 20 * 60 + 100);
});

test("kasa: wykładniczy wzrost dozwolony, teleport na 1e100 nie", () => {
  const prev = { cash: 1e12, golden: 0, clicks: 0 };
  // po 15 minutach 30× więcej to uczciwy idle — przechodzi w całości
  const honest = clampWorldScore(prev, { cash: 3e13, golden: 0, clicks: 0 }, 900);
  assert.equal(honest.cash, 3e13);
  // po minucie skok do 1e100 przycina się do sufitu
  const cheat = clampWorldScore(prev, { cash: 1e100, golden: 0, clicks: 0 }, 60);
  assert.ok(cheat.cash < 1e13, String(cheat.cash));
  // początek gry: przyrost bezwzględny pozwala rosnąć od zera
  const start = clampWorldScore(
    { cash: 100, golden: 0, clicks: 0 },
    { cash: 5e6, golden: 0, clicks: 0 },
    60,
  );
  assert.equal(start.cash, 5e6);
});

test("złote kupki rosną powoli", () => {
  const prev = { cash: 0, golden: 5, clicks: 0 };
  const s = clampWorldScore(prev, { cash: 0, golden: 99999, clicks: 0 }, 900);
  assert.equal(s.golden, 5 + 10 + 90);
});

test("rate limiter: limit na minutę", () => {
  const rl = new RateLimiter(3);
  assert.equal(rl.allow("1.2.3.4", 0), true);
  assert.equal(rl.allow("1.2.3.4", 1000), true);
  assert.equal(rl.allow("1.2.3.4", 2000), true);
  assert.equal(rl.allow("1.2.3.4", 3000), false);
  assert.equal(rl.allow("5.6.7.8", 3000), true); // inny IP
  assert.equal(rl.allow("1.2.3.4", 61_001), true); // okno minęło
});

// ---------- handler z mockiem D1 ----------

// Minimalny mock D1 rozumiejący zapytania z src/index.js.
function mockDb() {
  const players = new Map();
  const scores = new Map(); // `${playerId}|${world}` -> wiersz
  function run(sql, args) {
    if (sql.startsWith("CREATE")) return { results: [] };
    if (sql.includes("FROM players WHERE player_id")) {
      const p = players.get(args[0]);
      return { first: p ? { ...p } : null };
    }
    if (sql.includes("FROM scores WHERE player_id = ?")) {
      return {
        results: [...scores.values()]
          .filter((s) => s.player_id === args[0])
          .map((s) => ({ ...s })),
      };
    }
    if (sql.startsWith("INSERT INTO players")) {
      const [player_id, name, created_at, updated_at, last_submit_at] = args;
      const old = players.get(player_id);
      players.set(player_id, {
        player_id, name,
        created_at: old ? old.created_at : created_at,
        updated_at, last_submit_at,
      });
      return { results: [] };
    }
    if (sql.startsWith("INSERT INTO scores")) {
      const [player_id, world, cash, golden, clicks, updated_at] = args;
      scores.set(`${player_id}|${world}`, { player_id, world, cash, golden, clicks, updated_at });
      return { results: [] };
    }
    const topMatch = sql.match(/s\.(\w+) AS value[\s\S]*ORDER BY/);
    if (topMatch) {
      const cat = topMatch[1];
      const world = args[0];
      const rows = [...scores.values()]
        .filter((s) => s.world === world && s[cat] > 0)
        .sort((a, b) => b[cat] - a[cat])
        .slice(0, 50)
        .map((s) => ({ name: players.get(s.player_id).name, value: s[cat] }));
      return { results: rows };
    }
    const mineMatch = sql.match(/s\.(\w+) AS value, p\.name/);
    if (mineMatch) {
      const s = scores.get(`${args[0]}|${args[1]}`);
      return {
        first: s ? { value: s[mineMatch[1]], name: players.get(args[0]).name } : null,
      };
    }
    const countMatch = sql.match(/COUNT\(\*\) AS c FROM scores WHERE world = \? AND (\w+) > \?/);
    if (countMatch) {
      const c = [...scores.values()].filter(
        (s) => s.world === args[0] && s[countMatch[1]] > args[1],
      ).length;
      return { first: { c } };
    }
    throw new Error("mock D1: nieznane SQL: " + sql);
  }
  return {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async first() { return run(sql, args).first ?? null; },
        async all() { return { results: run(sql, args).results ?? [] }; },
        _run() { return run(sql, args); },
      };
      return stmt;
    },
    async batch(statements) {
      return statements.map((s) => s._run());
    },
    _players: players,
    _scores: scores,
  };
}

function req(path, options = {}) {
  return new Request("https://topka.test" + path, options);
}
function submitReq(body) {
  return req("/api/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("handler: health, CORS, submit, top, me, limit 60 s", async () => {
  const env = { DB: mockDb() };

  const health = await worker.fetch(req("/api/health"), env);
  assert.deepEqual(await health.json(), { ok: true, service: "poop-tycoon-topka", db: true });
  assert.equal(health.headers.get("Access-Control-Allow-Origin"), "*");

  const options = await worker.fetch(req("/api/submit", { method: "OPTIONS" }), env);
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("Access-Control-Allow-Origin"), "*");

  const r1 = await worker.fetch(submitReq({
    playerId: ID, name: "Mistrz",
    worlds: {
      classic: { cash: 5000, golden: 3, clicks: 100 },
      kawaii: { cash: 50, golden: 0, clicks: 5 },
    },
  }), env);
  assert.deepEqual(await r1.json(), { ok: true });

  const r2 = await worker.fetch(submitReq({
    playerId: "inny-gracz-987654321", name: "Drugi",
    worlds: { classic: { cash: 9000, golden: 1, clicks: 50 } },
  }), env);
  assert.deepEqual(await r2.json(), { ok: true });

  // wzrost wyników przed upływem 60 s -> 429
  const tooSoon = await worker.fetch(submitReq({
    playerId: ID, name: "Mistrz",
    worlds: { classic: { cash: 6000, golden: 3, clicks: 100 } },
  }), env);
  assert.equal(tooSoon.status, 429);
  assert.equal((await tooSoon.json()).ok, false);

  // sama zmiana nazwy przechodzi od razu
  const rename = await worker.fetch(submitReq({
    playerId: ID, name: "Mistrz Kupy",
    worlds: { classic: { cash: 5000, golden: 3, clicks: 100 } },
  }), env);
  assert.deepEqual(await rename.json(), { ok: true });

  const top = await worker.fetch(
    req(`/api/top?world=classic&category=cash&playerId=${ID}`), env);
  const topJson = await top.json();
  assert.equal(topJson.ok, true);
  assert.deepEqual(topJson.entries, [
    { rank: 1, name: "Drugi", value: 9000 },
    { rank: 2, name: "Mistrz Kupy", value: 5000 },
  ]);
  assert.deepEqual(topJson.me, { rank: 2, value: 5000, name: "Mistrz Kupy" });

  const topGolden = await worker.fetch(
    req("/api/top?world=classic&category=golden"), env);
  assert.equal((await topGolden.json()).me, null);

  const badWorld = await worker.fetch(req("/api/top?world=nieznany"), env);
  assert.equal((await badWorld.json()).ok, false);

  const profane = await worker.fetch(submitReq({
    playerId: "trzeci-gracz-111222", name: "kurwa",
    worlds: { classic: { cash: 1, golden: 0, clicks: 0 } },
  }), env);
  assert.equal(profane.status, 400);

  const notFound = await worker.fetch(req("/api/nie-ma"), env);
  assert.equal(notFound.status, 404);
});
