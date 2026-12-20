# Poop Tycoon — światowa topka (serwer)

Serwer światowej topki Poop Tycoon: Cloudflare Worker + baza D1.
Darmowy plan Cloudflare, bez karty i bez odnawiania czegokolwiek.
Kod: `src/index.js` (API) + `src/logic.js` (walidacja i anty-cheat).

## Wdrożenie z panelu Cloudflare (telefon, krok po kroku)

1. Panel Cloudflare → **Workers & Pages** → **Create** →
   **Import a repository** (połącz GitHub, wybierz repo
   `poopygamestudio/poop-tycoon`).
2. **Project name:** `poop-tycoon-topka`
3. **Root directory:** zostaw **puste** (konfiguracja `wrangler.toml`
   leży w głównym katalogu repo i wskazuje na `leaderboard/`).
4. **Build command:** zostaw **puste**.
5. **Deploy command:** `npx wrangler deploy`
6. Kliknij **Deploy** i poczekaj, aż budowanie się skończy.

To wszystko. Baza D1 o nazwie `poop-tycoon-topka` utworzy się sama
przy pierwszym deployu (binding `DB` w `wrangler.toml` celowo nie ma
`database_id` — Wrangler sam tworzy bazę), a tabele powstaną przy
pierwszym zapytaniu do API. Nie trzeba wykonywać `schema.sql`.

Po deployu Cloudflare pokaże adres Workera
(coś w stylu `https://poop-tycoon-topka.<konto>.workers.dev`).
Sprawdzenie: otwórz w przeglądarce `<adres>/api/health` — powinno
pokazać `{"ok":true,"service":"poop-tycoon-topka","db":true}`.

Każdy kolejny push do repo `main` sam wdroży nową wersję serwera.

### Gdyby deploy się wysypał na bazie D1 (plan B, ręcznie w panelu)

1. Panel Cloudflare → **Storage & Databases** → **D1 SQL Database** →
   **Create** → nazwa: `poop-tycoon-topka` → **Create**.
2. **Workers & Pages** → `poop-tycoon-topka` → **Settings** →
   **Bindings** → **Add** → **D1 database**:
   - Variable name: `DB`
   - D1 database: `poop-tycoon-topka`
   - **Deploy** / zapisz.
3. Wróć do projektu i kliknij **Retry deployment** (albo wgraj pustą
   zmianę do repo).
4. Tabele i tak utworzą się same. Gdybyś chciał/chciała utworzyć je
   ręcznie: **D1** → `poop-tycoon-topka` → zakładka **Console** →
   wklej zawartość `schema.sql` → **Execute**.

## API

### `GET /api/health`
```json
{"ok": true, "service": "poop-tycoon-topka", "db": true}
```

### `POST /api/submit`
Wysyłka wyników (gra robi to co ~15 minut, gdy wynik się zmienił).
`worlds` może zawierać dowolny podzbiór światów
`classic` / `kawaii` / `christmas`. `cash` to **łączna** zarobiona
kasa w danym świecie (nie bieżąca).

```json
{
  "playerId": "losowy-id-16-64-znaki",
  "name": "Nazwa gracza",
  "worlds": {
    "classic":   {"cash": 123456, "golden": 4, "clicks": 567},
    "kawaii":    {"cash": 0, "golden": 0, "clicks": 0},
    "christmas": {"cash": 0, "golden": 0, "clicks": 0}
  }
}
```
Odpowiedź: `{"ok": true}` albo `{"ok": false, "error": "powód"}`
(status 400 = złe dane, 429 = za częste wysyłanie).

### `GET /api/top?world=classic&category=cash&playerId=...`
`category`: `cash` | `golden` | `clicks`. `playerId` opcjonalny.
```json
{
  "ok": true,
  "entries": [{"rank": 1, "name": "...", "value": 123}, "...do 50"],
  "me": {"rank": 7, "value": 123, "name": "..."}
}
```
`me` jest `null`, gdy gracz nie ma jeszcze wyniku w tym świecie.

CORS jest otwarty (`Access-Control-Allow-Origin: *`), bo gra działa
z `file://`, Space, APK (WebView) i Windows.

## Ochrona przed oszukiwaniem

Pełnej ochrony nie ma (gra działa u gracza), serwer tylko odrzuca
rzeczy niemożliwe i spowalnia nadużycia:

- wyniki tylko rosną — serwer trzyma maksimum, cofanie jest ignorowane;
- wzrost jest przycinany do sufitu zależnego od czasu od ostatniej
  synchronizacji (kliknięcia maks. 20/s, złote kupki ~6/min, kasa
  mnożnikowo 10×/10 min + hojny przyrost na początek gry);
- pierwsza synchronizacja świata przyjmuje istniejący dorobek gracza
  (w granicach rozsądku), żeby uczciwy gracz nie został zablokowany;
- wyniki można podnosić maks. raz na 60 s na gracza (sama zmiana
  nazwy przechodzi od razu), limity zapytań na adres IP;
- filtr wulgaryzmów PL/EN w nazwach (też z leet i kropkami),
  walidacja typów i zakresów, nazwa 2–20 znaków bez znaków sterujących.

## Testy i praca lokalna

```bash
node --test leaderboard/test/topka.test.mjs   # z głównego katalogu repo
npx wrangler dev --local                      # lokalny serwer z lokalną D1
```

Pliki:
- `src/index.js` — Worker (routing, D1, CORS, limity IP)
- `src/logic.js` — walidacja, filtr nazw, anty-cheat (czysta logika)
- `schema.sql` — schemat bazy (do wglądu; tabele tworzą się same)
- `test/topka.test.mjs` — testy jednostkowe + handler na mocku D1
- `wrangler.toml` — kopia konfiguracji do pracy z tego folderu;
  przy wdrożeniu z GitHuba używany jest `wrangler.toml` z katalogu
  głównego repo (edytuj oba przy zmianach)
