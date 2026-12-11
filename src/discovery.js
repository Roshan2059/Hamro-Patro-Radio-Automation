'use strict';

const { sleep } = require('./utils');

// The exact radio button locator supplied for this audit. Do not introduce
// or rely on any other locator for identifying the radio control (per spec
// section 3 / 28). We match on the full set of class tokens rather than a
// raw CSS string so we don't have to worry about escaping Tailwind's
// colon-bearing utility classes (e.g. hover:border-primary) inside a CSS
// selector — classList.contains() compares literal strings, which is exactly
// equivalent to "this element has this class" and does not change what gets
// matched.
const RADIO_BUTTON_CLASS_STRING =
  'group hp-card-surface flex h-full w-full flex-col items-center gap-2 p-3 text-center outline-none transition-colors hover:border-primary focus-visible:ring-2 focus-visible:ring-primary';
const RADIO_BUTTON_CLASS_TOKENS = RADIO_BUTTON_CLASS_STRING.split(/\s+/).filter(Boolean);

const STABLE_ROUNDS_REQUIRED = 3; // consecutive unchanged scroll rounds before we consider loading complete
const MAX_SCROLL_ROUNDS = 200;
const SCROLL_WAIT_MS = 650;

/**
 * Scrolls the page to force lazy-loaded "All" section stations to load, then
 * returns the full, de-duplicated, DOM-order list of All-section radios.
 * Each returned record gets a stable `data-qa-radio-id` attribute injected
 * onto its actual button element so the test phase can re-locate the exact
 * same node (the provided hp-card-surface locator itself has no unique id).
 */
async function discoverAllSectionRadios(page, { log }) {
  log('Discovering All-section radio stations (scrolling to trigger lazy loading)...');

  let stableRounds = 0;
  let lastCount = -1;

  for (let round = 0; round < MAX_SCROLL_ROUNDS; round++) {
    const count = await page.evaluate(
      ({ classTokens }) => {
        function elementMatches(el) {
          if (!el.classList || !el.classList.contains('hp-card-surface')) return false;
          return classTokens.every((t) => el.classList.contains(t));
        }

        // Identify the "Top Radios" wrapper so we can exclude it later; we
        // don't exclude here, just counting total matches on the page is
        // enough to detect when lazy-loading has stopped adding new nodes.
        return Array.from(document.querySelectorAll('[class*="hp-card-surface"]')).filter(elementMatches)
          .length;
      },
      { classTokens: RADIO_BUTTON_CLASS_TOKENS }
    );

    if (count === lastCount) {
      stableRounds += 1;
    } else {
      stableRounds = 0;
      lastCount = count;
    }

    if (stableRounds >= STABLE_ROUNDS_REQUIRED) {
      break;
    }

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(SCROLL_WAIT_MS);
  }

  // Scroll back to top before we start clicking so viewport state is predictable.
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);

  const discovered = await page.evaluate(
    ({ classTokens }) => {
      function elementMatches(el) {
        if (!el.classList || !el.classList.contains('hp-card-surface')) return false;
        return classTokens.every((t) => el.classList.contains(t));
      }

      // Find the "Top Radios" heading (exact, case-insensitive, trimmed text
      // match on a single node) and treat its nearest ancestor that also
      // contains at least one candidate card as the excluded "Top Radios"
      // container. This is deliberately conservative: if we can't find a
      // Top Radios heading at all, we exclude nothing extra (every matched
      // card is treated as belonging to the All section) rather than
      // guessing.
      let topRadiosContainer = null;
      const allNodes = Array.from(document.querySelectorAll('body *'));
      const headingCandidates = allNodes.filter((el) => {
        const text = (el.textContent || '').trim().toLowerCase();
        return text === 'top radios' && el.children.length === 0;
      });

      for (const heading of headingCandidates) {
        let ancestor = heading.parentElement;
        while (ancestor && ancestor !== document.body) {
          if (ancestor.querySelector('[class*="hp-card-surface"]')) {
            topRadiosContainer = ancestor;
            break;
          }
          ancestor = ancestor.parentElement;
        }
        if (topRadiosContainer) break;
      }

      const candidates = Array.from(document.querySelectorAll('[class*="hp-card-surface"]')).filter(
        elementMatches
      );

      const allSectionCards = candidates.filter((el) => {
        if (!topRadiosContainer) return true;
        return !topRadiosContainer.contains(el);
      });

      // De-duplicate defensively (in case of accidental duplicate renders).
      const seen = new Set();
      const uniqueCards = [];
      for (const el of allSectionCards) {
        if (seen.has(el)) continue;
        seen.add(el);
        uniqueCards.push(el);
      }

      const records = uniqueCards.map((el, index) => {
        const id = `r-${index}`;
        el.setAttribute('data-qa-radio-id', id);

        const rawText = (el.textContent || '').replace(/\s+/g, ' ').trim();
        // Heuristic split: station name is generally the leading text before
        // a frequency pattern like "90.0 MHz" / "Online"; we keep the raw
        // text too so nothing is lost if the heuristic is imperfect.
        const freqMatch = rawText.match(/(\d{2,3}(?:\.\d{1,2})?\s?MHz|Online)/i);
        let name = rawText;
        let frequency = null;
        let location = null;
        if (freqMatch) {
          const idx = rawText.indexOf(freqMatch[0]);
          name = rawText.slice(0, idx).trim();
          const rest = rawText.slice(idx);
          frequency = freqMatch[0].trim();
          location = rest.slice(freqMatch[0].length).trim() || null;
        }

        let stationUrl = null;
        const link = el.closest('a') || el.querySelector('a');
        if (link && link.href) stationUrl = link.href;

        return {
          id,
          domOrderIndex: index,
          name: name || rawText || `Unnamed station ${index + 1}`,
          frequency,
          location,
          rawText,
          stationUrl,
        };
      });

      return {
        totalOnPage: candidates.length,
        excludedAsTopRadios: candidates.length - uniqueCards.length,
        records,
        topRadiosContainerFound: Boolean(topRadiosContainer),
      };
    },
    { classTokens: RADIO_BUTTON_CLASS_TOKENS }
  );

  log(
    `Discovery complete. Total hp-card-surface elements on page: ${discovered.totalOnPage}. ` +
      `Top Radios excluded: ${discovered.excludedAsTopRadios} (Top Radios heading found: ${discovered.topRadiosContainerFound}). ` +
      `All-section radios discovered: ${discovered.records.length}.`
  );

  return discovered.records;
}

module.exports = { discoverAllSectionRadios, RADIO_BUTTON_CLASS_STRING };
