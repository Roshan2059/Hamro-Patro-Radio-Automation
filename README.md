# Hamro Patro Radio QA Audit

Playwright-based automated QA audit that verifies **actual audio playback**
(not just a successful click) for every radio station in the **"All"**
section of https://www.hamropatro.com/en/radio — with "Top Radios" fully
excluded, and stations tested **bottom → top**.

## 1. Requirements

- Node.js 18+ (tested on Node 22)
- npm

## 2. Install

```bash
npm install
npx playwright install chromium
```

## 3. Run

```bash
npm run test:radio
```

By default the browser runs **headless**. To watch it click through radios:

```bash
HEADLESS=false npm run test:radio
```

> The full run tests every station in the All section with a ~15s
> hold-and-verify window per station, so on a page with dozens of stations
> this will take a while. Progress prints to the terminal live, and partial
> results are still written to disk if the process is interrupted (rerun to
> regenerate a full report).

## 4. What it does

1. Loads the radio page and scrolls to force any lazy-loaded "All" section
   stations to render.
2. Identifies every radio button using **only** the provided locator (all
   Tailwind class tokens on `hp-card-surface`), and excludes anything that
   lives inside the "Top Radios" container.
3. Reverses the discovered DOM order so stations are tested **bottom → top**.
4. Prints the full inventory before testing starts.
5. For each station: clicks it, waits for the player to initialize, inspects
   the actual `<audio>`/`<video>` element (`paused`, `currentTime`,
   `readyState`, `networkState`, `currentSrc`, `duration`, `error`), and
   confirms `currentTime` is actually increasing before calling it
   `WORKING`. A successful click, UI change, or 200 response is **never**
   treated as proof of playback on its own.
6. Captures network requests/responses/failures for each station and
   heuristically identifies the actual stream request (never assumes the
   first request fired is the audio stream).
7. Retries a failed station once (max 2 attempts total) before finalizing a
   status.
8. Classifies each station as `WORKING`, `NOT_WORKING`, `INTERMITTENT`,
   `BLOCKED_ENVIRONMENT`, `METADATA_ONLY_NO_STREAM`, or `NOT_TESTED`.
9. Screenshots every failed/problematic station.
10. Generates JSON, CSV, and HTML reports plus raw network/console logs.

## 5. Output locations

| What | Where |
|---|---|
| Full raw evidence | `reports/radio-test-results.json` |
| Spreadsheet-friendly results | `reports/radio-test-results.csv` |
| Human-readable report | `reports/radio-test-report.html` |
| Raw network log (JSON lines) | `logs/network.log` |
| Console/page errors | `logs/console.log` |
| Failure screenshots | `artifacts/screenshots/` |

## 6. Project layout

```
package.json
src/
  radio-audit.js       — orchestrator (entry point run by `npm run test:radio`)
  discovery.js          — finds All-section radios, handles lazy-load scrolling
  playback-tester.js    — clicks a station and verifies actual audio playback
  network-monitor.js    — captures request/response/failure evidence
  report-generator.js   — builds the JSON/CSV/HTML reports
  utils.js               — shared helpers (sleep, slugify, cause classification)
reports/        (generated)
logs/           (generated)
artifacts/screenshots/ (generated)
```

## 7. Notes / honesty about limitations

- The station name/frequency/location fields are parsed from each card's
  visible text with a best-effort heuristic (looking for a `MHz`/`Online`
  marker). If a station's card text doesn't match that pattern, the raw text
  is kept as the `name` so nothing is silently dropped.
- If the site's markup changes (e.g. the `hp-card-surface` class set changes,
  or the "Top Radios" heading text changes), discovery may return 0 stations
  or fail to exclude Top Radios correctly — the script logs exactly what it
  found (`Total hp-card-surface elements`, `Top Radios excluded`, etc.) so
  this is easy to diagnose rather than silently wrong.
- Results depend on real network conditions and the state of each station's
  stream at the time of the run — a station can legitimately flip between
  `WORKING` and `NOT_WORKING` across separate runs. Nothing is cached or
  faked between runs; every report reflects a fresh execution against the
  live site.
