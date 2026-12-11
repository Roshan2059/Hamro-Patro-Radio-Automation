'use strict';

const path = require('path');
const { sleep, nowIso, slugify, classifyLikelyCause } = require('./utils');

const MAX_ATTEMPTS = 2;
const INITIAL_WAIT_MS = 2500; // let the player/stream initialize after click
const SAMPLE_GAP_MS = 5000; // gap between currentTime samples
const HOLD_PLAYBACK_MS = 10000; // keep playback running ~10-15s total once confirmed started
const MEDIA_DISCOVERY_TIMEOUT_MS = 6000;

async function findActiveMediaHandle(page) {
  // Returns a JSHandle to the audio/video element most likely to be the
  // active player, or null. We never assume a specific selector for the
  // player itself (the spec locator is for the clickable card, not the
  // <audio> element), so we inspect whatever media elements exist.
  return page.evaluateHandle(() => {
    const elements = Array.from(document.querySelectorAll('audio, video'));
    if (!elements.length) return null;
    // Prefer one that is actively playing or has progressed.
    const playing = elements.find((el) => !el.paused && !el.ended && el.currentTime > 0);
    if (playing) return playing;
    // Otherwise prefer one with a non-empty currentSrc (most recently targeted).
    const withSrc = elements.filter((el) => el.currentSrc);
    if (withSrc.length) return withSrc[withSrc.length - 1];
    return elements[elements.length - 1];
  });
}

async function readMediaState(page, mediaHandle) {
  if (!mediaHandle) return null;
  const jsHandle = mediaHandle.asElement ? mediaHandle : mediaHandle;
  try {
    return await page.evaluate((el) => {
      if (!el) return null;
      return {
        paused: el.paused,
        ended: el.ended,
        currentTime: el.currentTime,
        readyState: el.readyState,
        networkState: el.networkState,
        currentSrc: el.currentSrc || null,
        duration: Number.isFinite(el.duration) ? el.duration : null,
        error: el.error ? { code: el.error.code, message: el.error.message || null } : null,
      };
    }, jsHandle);
  } catch (e) {
    return null;
  }
}

/**
 * Runs the full actual-playback verification for a single station, with up
 * to MAX_ATTEMPTS attempts, and returns a complete evidence record.
 */
async function testStationPlayback(page, station, ctx) {
  const { networkMonitor, screenshotsDir, testOrder, total, log, getConsoleErrorsSince, getPageErrorsSince } = ctx;

  const result = {
    station: station.name,
    frequency: station.frequency,
    location: station.location,
    stationUrl: station.stationUrl,
    testOrder,
    total,
    status: 'NOT_TESTED',
    playbackStarted: false,
    currentTimeBefore: null,
    currentTimeAfter: null,
    streamUrl: null,
    requestUrl: null,
    httpStatus: null,
    contentType: null,
    responseNote: null,
    requestFailure: null,
    consoleErrors: [],
    pageErrors: [],
    mediaError: null,
    attempts: 0,
    likelyCause: null,
    screenshot: null,
    testedAt: nowIso(),
    playbackDurationSeconds: null,
  };

  const locator = page.locator(`[data-qa-radio-id="${station.id}"]`);
  const buttonCount = await locator.count().catch(() => 0);

  if (buttonCount === 0) {
    result.status = 'NOT_TESTED';
    result.likelyCause = 'Radio button locator could not be found on the page at test time';
    return result;
  }

  let attemptSucceeded = false;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS && !attemptSucceeded; attempt++) {
    result.attempts = attempt;
    const attemptStartTs = Date.now();

    try {
      await locator.scrollIntoViewIfNeeded({ timeout: 8000 });
      await locator.click({ timeout: 8000 });
    } catch (clickErr) {
      result.requestFailure = `Click failed: ${clickErr.message}`;
      if (attempt === MAX_ATTEMPTS) {
        result.status = 'NOT_WORKING';
      }
      continue;
    }

    await sleep(INITIAL_WAIT_MS);

    // Wait (briefly) for a media element to actually appear/populate a src.
    let mediaHandle = null;
    const mediaDeadline = Date.now() + MEDIA_DISCOVERY_TIMEOUT_MS;
    while (Date.now() < mediaDeadline) {
      mediaHandle = await findActiveMediaHandle(page);
      const state = await readMediaState(page, mediaHandle);
      if (state && (state.currentSrc || !state.paused)) break;
      await sleep(400);
    }

    const stateBefore = await readMediaState(page, mediaHandle);
    result.currentTimeBefore = stateBefore ? stateBefore.currentTime : null;

    await sleep(SAMPLE_GAP_MS);

    const stateAfterFirstSample = await readMediaState(page, mediaHandle);
    result.currentTimeAfter = stateAfterFirstSample ? stateAfterFirstSample.currentTime : null;

    const attemptEndTs = Date.now();

    // Network evidence for this attempt's time window.
    const streamReq = networkMonitor.findLikelyStreamRequest(attemptStartTs, attemptEndTs + 2000);
    if (streamReq) {
      result.streamUrl = streamReq.url;
      result.requestUrl = streamReq.url;
      result.httpStatus = streamReq.status;
      result.contentType =
        (streamReq.headers && (streamReq.headers['content-type'] || streamReq.headers['Content-Type'])) || null;
      result.requestFailure = streamReq.failure || result.requestFailure;
    }

    result.consoleErrors = getConsoleErrorsSince(attemptStartTs, attemptEndTs + 2000);
    result.pageErrors = getPageErrorsSince(attemptStartTs, attemptEndTs + 2000);
    result.mediaError = stateAfterFirstSample && stateAfterFirstSample.error ? stateAfterFirstSample.error : null;

    const progressed =
      stateBefore &&
      stateAfterFirstSample &&
      typeof stateBefore.currentTime === 'number' &&
      typeof stateAfterFirstSample.currentTime === 'number' &&
      stateAfterFirstSample.currentTime > stateBefore.currentTime + 0.05;

    const notPaused = stateAfterFirstSample ? !stateAfterFirstSample.paused : false;
    const noError = !result.mediaError;

    if (progressed && notPaused && noError) {
      // Hold playback a bit longer, then re-check for intermittency before
      // declaring success.
      await sleep(HOLD_PLAYBACK_MS - SAMPLE_GAP_MS > 0 ? HOLD_PLAYBACK_MS - SAMPLE_GAP_MS : 0);
      const stateFinal = await readMediaState(page, mediaHandle);
      const stillHealthy =
        stateFinal && !stateFinal.paused && !stateFinal.error && stateFinal.currentTime >= stateAfterFirstSample.currentTime;

      result.playbackStarted = true;
      result.currentTimeAfter = stateFinal ? stateFinal.currentTime : result.currentTimeAfter;
      result.playbackDurationSeconds =
        stateFinal && result.currentTimeBefore != null ? Number((stateFinal.currentTime - result.currentTimeBefore).toFixed(2)) : null;

      if (stillHealthy) {
        result.status = 'WORKING';
        attemptSucceeded = true;
      } else {
        result.status = 'INTERMITTENT';
        result.mediaError = stateFinal && stateFinal.error ? stateFinal.error : result.mediaError;
        attemptSucceeded = true; // don't burn a second attempt on a confirmed intermittent stream
      }
    } else {
      // Did not start cleanly on this attempt.
      const autoplayBlocked = (result.consoleErrors || []).some((e) => /notallowederror|autoplay/i.test(e));
      if (autoplayBlocked) {
        result.status = 'BLOCKED_ENVIRONMENT';
        attemptSucceeded = true; // retrying won't fix an environment restriction
      } else if (!result.streamUrl) {
        result.status = 'METADATA_ONLY_NO_STREAM';
      } else {
        result.status = 'NOT_WORKING';
      }
    }

    // Stop/pause playback before moving on, whatever the outcome.
    try {
      await page.evaluate((el) => {
        if (el && typeof el.pause === 'function') el.pause();
      }, mediaHandle);
    } catch (_) {
      /* media element may no longer exist; nothing to clean up */
    }

    if (!attemptSucceeded && attempt === MAX_ATTEMPTS) {
      // Final failed attempt: capture a screenshot as required evidence.
      try {
        const filename = `radio_${slugify(station.name)}_failure.png`;
        const filepath = path.join(screenshotsDir, filename);
        await page.screenshot({ path: filepath, fullPage: false }).catch(() => {});
        result.screenshot = `artifacts/screenshots/${filename}`;
      } catch (_) {
        result.screenshot = null;
      }
    }
  }

  if (result.status === 'WORKING' || result.status === 'INTERMITTENT' || result.status === 'BLOCKED_ENVIRONMENT') {
    if (result.status !== 'WORKING' && !result.screenshot) {
      try {
        const filename = `radio_${slugify(station.name)}_${result.status.toLowerCase()}.png`;
        const filepath = path.join(screenshotsDir, filename);
        await page.screenshot({ path: filepath, fullPage: false }).catch(() => {});
        result.screenshot = `artifacts/screenshots/${filename}`;
      } catch (_) {
        /* best effort only */
      }
    }
  }

  result.likelyCause =
    result.status === 'WORKING'
      ? 'Playback verified: currentTime progressed and media remained healthy.'
      : classifyLikelyCause(result);

  return result;
}

module.exports = { testStationPlayback, MAX_ATTEMPTS };
