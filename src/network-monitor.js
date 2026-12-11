'use strict';

const fs = require('fs');
const path = require('path');

const AUDIO_EXT_RE = /\.(mp3|aac|m3u8?|pls|ogg|opus|flac|wav)(\?|$)/i;
const STREAM_HINT_RE = /(icecast|shoutcast|stream|radio|listen|live|broadcast|ice\/|;stream)/i;

/**
 * Captures network requests/responses/failures for the whole page session
 * so we can reconstruct DevTools-equivalent evidence for each station without
 * relying on screenshots of DevTools itself.
 */
class NetworkMonitor {
  constructor(page, logDir) {
    this.page = page;
    this.logPath = path.join(logDir, 'network.log');
    this.entries = []; // { url, method, status, statusText, headers, resourceType, startedAt, failure, ok }
    this._byUrl = new Map();

    this._onRequest = (request) => {
      const entry = {
        url: request.url(),
        method: request.method(),
        resourceType: request.resourceType(),
        startedAt: Date.now(),
        status: null,
        statusText: null,
        headers: null,
        failure: null,
      };
      this._byUrl.set(request, entry);
      this.entries.push(entry);
    };

    this._onResponse = async (response) => {
      const request = response.request();
      const entry = this._byUrl.get(request);
      if (!entry) return;
      try {
        entry.status = response.status();
        entry.statusText = response.statusText();
        entry.headers = response.headers();
      } catch (_) {
        // response may be gone; leave fields null rather than fabricate them
      }
      this._append(entry);
    };

    this._onRequestFailed = (request) => {
      const entry = this._byUrl.get(request);
      if (!entry) return;
      entry.failure = (request.failure() && request.failure().errorText) || 'unknown failure';
      this._append(entry);
    };

    page.on('request', this._onRequest);
    page.on('response', this._onResponse);
    page.on('requestfailed', this._onRequestFailed);

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(this.logPath, '', 'utf8');
  }

  _append(entry) {
    const line = JSON.stringify({
      time: new Date(entry.startedAt).toISOString(),
      method: entry.method,
      url: entry.url,
      status: entry.status,
      statusText: entry.statusText,
      failure: entry.failure,
      resourceType: entry.resourceType,
    });
    fs.appendFileSync(this.logPath, line + '\n', 'utf8');
  }

  /**
   * Returns entries seen within [fromTs, toTs] (ms epoch), newest-safe copy.
   */
  entriesSince(fromTs, toTs) {
    return this.entries.filter((e) => e.startedAt >= fromTs && e.startedAt <= toTs);
  }

  /**
   * Best-effort identification of the "actual" audio stream request among
   * everything fired in a time window. Never assumes the first request is
   * the stream; scores candidates instead.
   */
  findLikelyStreamRequest(fromTs, toTs) {
    const candidates = this.entriesSince(fromTs, toTs);
    if (!candidates.length) return null;

    let best = null;
    let bestScore = -Infinity;

    for (const c of candidates) {
      let score = 0;
      const contentType = (c.headers && (c.headers['content-type'] || c.headers['Content-Type'])) || '';

      if (/^audio\//i.test(contentType)) score += 10;
      if (/mpegurl|x-scpls|ogg/i.test(contentType)) score += 8;
      if (AUDIO_EXT_RE.test(c.url)) score += 6;
      if (STREAM_HINT_RE.test(c.url)) score += 3;
      if (c.resourceType === 'media') score += 5;
      if (c.resourceType === 'xhr' || c.resourceType === 'fetch') score += 1;
      if (c.status && c.status >= 200 && c.status < 400) score += 1;
      if (c.failure) score -= 2; // still a candidate, but lower priority than a success
      if (/\.(png|jpg|jpeg|gif|svg|webp|css|woff2?|ico)(\?|$)/i.test(c.url)) score -= 20; // never treat static assets as the stream

      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }

    // Require a minimally plausible score; otherwise report "no stream identified"
    // rather than fabricating one from an unrelated request.
    return bestScore > 0 ? best : null;
  }

  dispose() {
    this.page.off('request', this._onRequest);
    this.page.off('response', this._onResponse);
    this.page.off('requestfailed', this._onRequestFailed);
  }
}

module.exports = { NetworkMonitor };
