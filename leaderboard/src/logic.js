// Poop Tycoon — światowa topka: czysta logika (walidacja + anty-cheat).
// Bez zależności od Cloudflare, żeby dało się testować w Node.

export const WORLDS = ["classic", "kawaii", "christmas"];
export const CATEGORIES = ["cash", "golden", "clicks"];

// Twarde sufity (absurdalne wartości odrzucamy w walidacji).
export const CAPS = {
  cash: 1e150, // łączna zarobiona kasa, REAL; idle rośnie wykładniczo
  golden: 1e12, // złote kupki
  clicks: 1e12, // kliknięcia
};

// Sufity pierwszej synchronizacji świata (istniejący zapis gracza).
// Pierwszy wynik przyjmujemy taki, jaki jest — uczciwy gracz z dużym
// dorobkiem nie może zostać zablokowany — ale w granicach rozsądku.
export const FIRST_SYNC_CAPS = {
  cash: 1e150,
  golden: 1e9,
  clicks: 1e9, // ~1,5 roku klikania 20/s bez przerwy
};

export const SUBMIT_MIN_INTERVAL_MS = 60_000; // maks. 1 zapis wyników / 60 s / gracz
export const IP_SUBMIT_PER_MIN = 20;
export const IP_REQUESTS_PER_MIN = 300;

const PLAYER_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

// Filtr wulgaryzmów PL/EN. Sprawdzamy nazwę znormalizowaną: małe litery,
// bez polskich znaków, z zamianą leet (0→o, 1→i, 3→e, 4→a, 5→s, 7→t,
// @→a, $→s) i bez znaków niebędących literami, więc "k.u.r.w.a" też wpada.
const BANNED = [
  // PL
  "kurwa", "kurwy", "kurew", "chuj", "huj", "pizda", "pierdol", "jebac",
  "jebany", "jebana", "skurwysyn", "skurwiel", "dziwka", "szmata", "cwel",
  "kutas", "cipka", "cipa", "pedal", "ciota", "zjeb", "wyjeb", "dojeb",
  "przyjeb", "odjeb", "najeb", "rozjeb", "spierdalaj", "wypierdalaj",
  "pierdolic", "pierdole", "chujowy", "chujowa", "pizdeczka",
  // EN
  "fuck", "motherfucker", "shit", "bitch", "cunt", "nigger", "nigga",
  "faggot", "whore", "slut", "dick", "pussy", "asshole", "bastard",
  "cock", "porn", "rapist", "pedophile", "hitler", "nazi",
];

export function normalizeForFilter(text) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // znaki diakrytyczne po NFD
    .replace(/ł/g, "l")
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/@/g, "a")
    .replace(/\$/g, "s")
    .replace(/[^a-z]/g, "");
}

export function containsProfanity(name) {
  const compact = normalizeForFilter(name);
  if (!compact) return false;
  return BANNED.some((word) => compact.includes(word));
}

// Czyści nazwę: usuwa znaki sterujące, przycina i zwija białe znaki.
// Zwraca { ok: true, name } albo { ok: false, error }.
export function sanitizeName(raw) {
  if (typeof raw !== "string") {
    return { ok: false, error: "Brak nazwy gracza." };
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const length = [...cleaned].length;
  if (length < 2 || length > 20) {
    return { ok: false, error: "Nazwa musi mieć od 2 do 20 znaków." };
  }
  if (containsProfanity(cleaned)) {
    return { ok: false, error: "Ta nazwa jest niedozwolona. Wybierz inną." };
  }
  return { ok: true, name: cleaned };
}

function validateNumber(value, cap, label) {
  if (value === undefined || value === null) return { ok: true, value: 0 };
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: `Nieprawidłowa wartość: ${label}.` };
  }
  if (value < 0) {
    return { ok: false, error: `Ujemna wartość: ${label}.` };
  }
  if (value > cap) {
    return { ok: false, error: `Zbyt duża wartość: ${label}.` };
  }
  return { ok: true, value };
}

// Waliduje ciało POST /api/submit.
// Zwraca { ok: true, playerId, name, worlds } albo { ok: false, error }.
// worlds: { classic?: {cash, golden, clicks}, kawaii?: ..., christmas?: ... }
export function validateSubmit(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Nieprawidłowe dane." };
  }
  const { playerId, name, worlds } = body;
  if (typeof playerId !== "string" || !PLAYER_ID_RE.test(playerId)) {
    return { ok: false, error: "Nieprawidłowy identyfikator gracza." };
  }
  const nameResult = sanitizeName(name);
  if (!nameResult.ok) return nameResult;

  if (!worlds || typeof worlds !== "object" || Array.isArray(worlds)) {
    return { ok: false, error: "Brak wyników światów." };
  }
  const cleanWorlds = {};
  for (const world of WORLDS) {
    const entry = worlds[world];
    if (entry === undefined) continue; // dowolny podzbiór światów
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { ok: false, error: `Nieprawidłowe wyniki świata: ${world}.` };
    }
    const cash = validateNumber(entry.cash, CAPS.cash, "kasa");
    if (!cash.ok) return cash;
    const golden = validateNumber(entry.golden, CAPS.golden, "złote kupki");
    if (!golden.ok) return golden;
    const clicks = validateNumber(entry.clicks, CAPS.clicks, "kliknięcia");
    if (!clicks.ok) return clicks;
    cleanWorlds[world] = {
      cash: cash.value,
      golden: Math.floor(golden.value),
      clicks: Math.floor(clicks.value),
    };
  }
  if (Object.keys(cleanWorlds).length === 0) {
    return { ok: false, error: "Brak wyników światów." };
  }
  return { ok: true, playerId, name: nameResult.name, worlds: cleanWorlds };
}

// Anty-cheat dla jednego świata. Wyniki tylko rosną: serwer trzyma max,
// a wzrost przycina do sufitu zależnego od czasu od ostatniej synchronizacji.
// prev = null przy pierwszej synchronizacji tego świata.
// Zwraca wynik, który ma zostać zapisany.
export function clampWorldScore(prev, submitted, elapsedSeconds) {
  if (!prev) {
    return {
      cash: Math.min(submitted.cash, FIRST_SYNC_CAPS.cash),
      golden: Math.min(submitted.golden, FIRST_SYNC_CAPS.golden),
      clicks: Math.min(submitted.clicks, FIRST_SYNC_CAPS.clicks),
    };
  }
  const elapsed = Math.max(0, elapsedSeconds);

  // Kliknięcia: człowiek nie klika szybciej niż ~20/s.
  const maxClicks = prev.clicks + 20 * elapsed + 100;

  // Złote kupki: rzadkie wydarzenie, hojnie 6/min + zapas na start.
  const maxGolden = prev.golden + 10 + elapsed / 10;

  // Kasa: idle rośnie wykładniczo, więc sufit jest mnożnikowy
  // (10× na 10 minut) plus hojny przyrost bezwzględny na początek gry.
  const cashFactor = Math.pow(10, elapsed / 600);
  const maxCash = Math.max(
    prev.cash * cashFactor,
    prev.cash + 1e7 + (1e6 * elapsed) / 60,
  );

  return {
    cash: Math.max(prev.cash, Math.min(submitted.cash, maxCash)),
    golden: Math.max(prev.golden, Math.min(submitted.golden, Math.floor(maxGolden))),
    clicks: Math.max(prev.clicks, Math.min(submitted.clicks, Math.floor(maxClicks))),
  };
}

// Czy zapis podnosi którykolwiek wynik względem poprzedniego stanu?
// (Do limitu 60 s: sama zmiana nazwy bez wzrostu wyników przechodzi.)
export function scoresIncrease(prevByWorld, nextByWorld) {
  for (const [world, next] of Object.entries(nextByWorld)) {
    const prev = prevByWorld[world];
    if (!prev) {
      if (next.cash > 0 || next.golden > 0 || next.clicks > 0) return true;
      continue;
    }
    if (next.cash > prev.cash || next.golden > prev.golden || next.clicks > prev.clicks) {
      return true;
    }
  }
  return false;
}

// Prosty limiter w pamięci izolatu (best effort; izolaty są ulotne,
// więc to hamulec na nadużycia, nie twarda gwarancja).
export class RateLimiter {
  constructor(limitPerMinute) {
    this.limit = limitPerMinute;
    this.hits = new Map(); // klucz -> tablica znaczników czasu (ms)
  }

  // true = dozwolone, false = przekroczony limit.
  allow(key, nowMs) {
    const windowStart = nowMs - 60_000;
    let stamps = this.hits.get(key);
    if (!stamps) {
      stamps = [];
      this.hits.set(key, stamps);
    }
    while (stamps.length && stamps[0] <= windowStart) stamps.shift();
    if (stamps.length >= this.limit) return false;
    stamps.push(nowMs);
    // Sprzątanie, żeby mapa nie rosła bez końca.
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) {
        if (!v.length || v[v.length - 1] <= windowStart) this.hits.delete(k);
      }
    }
    return true;
  }
}
