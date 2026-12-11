'use strict';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowIso() {
  return new Date().toISOString();
}

function slugify(name) {
  return String(name || 'unknown-station')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 80) || 'unknown-station';
}

// Best-effort classification of a likely technical cause from the evidence
// collected for a given station. Never invents facts that were not observed;
// only groups facts that were already captured.
function classifyLikelyCause(evidence) {
  const { httpStatus, requestFailure, mediaError, consoleErrors, pageErrors, streamUrl } = evidence;

  if (!streamUrl) {
    return 'No stream URL identified (metadata only / no playable source found)';
  }
  if (requestFailure) {
    return `Network-level request failure: ${requestFailure}`;
  }
  if (httpStatus && [502, 503, 504].includes(httpStatus)) {
    return `Stream server error (HTTP ${httpStatus})`;
  }
  if (httpStatus && [401, 403].includes(httpStatus)) {
    return `Stream access denied (HTTP ${httpStatus})`;
  }
  if (httpStatus && httpStatus === 404) {
    return 'Stream endpoint not found (HTTP 404)';
  }
  if (httpStatus && httpStatus >= 400) {
    return `Stream request returned HTTP ${httpStatus}`;
  }
  if (mediaError && mediaError.code) {
    const codes = {
      1: 'MEDIA_ERR_ABORTED — playback aborted',
      2: 'MEDIA_ERR_NETWORK — network error while fetching media',
      3: 'MEDIA_ERR_DECODE — media could not be decoded',
      4: 'MEDIA_ERR_SRC_NOT_SUPPORTED — media format/source not supported',
    };
    return codes[mediaError.code] || `Media error code ${mediaError.code}`;
  }
  if ((consoleErrors || []).some((e) => /cors/i.test(e))) {
    return 'CORS error blocking stream playback';
  }
  if ((pageErrors || []).length) {
    return 'Unhandled JavaScript error during playback attempt';
  }
  return 'Unable to verify — no conclusive technical evidence captured';
}

module.exports = { sleep, nowIso, slugify, classifyLikelyCause };
