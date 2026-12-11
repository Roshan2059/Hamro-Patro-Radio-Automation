'use strict';

const fs = require('fs');
const path = require('path');

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildSummary(results) {
  const summary = {
    total: results.length,
    tested: 0,
    WORKING: 0,
    NOT_WORKING: 0,
    INTERMITTENT: 0,
    BLOCKED_ENVIRONMENT: 0,
    METADATA_ONLY_NO_STREAM: 0,
    NOT_TESTED: 0,
  };
  for (const r of results) {
    if (r.status !== 'NOT_TESTED') summary.tested += 1;
    if (summary[r.status] !== undefined) summary[r.status] += 1;
  }
  return summary;
}

function buildFailureGroups(results) {
  const groups = {
    'Stream Server Errors': {},
    'Missing Stream': 0,
    CORS: 0,
    'Media Decode': 0,
    'Network Timeout': 0,
    'Frontend/API': 0,
    Other: 0,
  };

  for (const r of results) {
    if (r.status === 'WORKING' || r.status === 'NOT_TESTED') continue;
    const cause = r.likelyCause || '';

    const serverErrorMatch = cause.match(/HTTP (\d{3})/);
    if (serverErrorMatch && ['502', '503', '504'].includes(serverErrorMatch[1])) {
      const key = serverErrorMatch[1];
      groups['Stream Server Errors'][key] = (groups['Stream Server Errors'][key] || 0) + 1;
    } else if (/no stream url/i.test(cause)) {
      groups['Missing Stream'] += 1;
    } else if (/cors/i.test(cause)) {
      groups.CORS += 1;
    } else if (/decode/i.test(cause)) {
      groups['Media Decode'] += 1;
    } else if (/timeout|timed out|ERR_TIMED_OUT/i.test(cause)) {
      groups['Network Timeout'] += 1;
    } else if (/HTTP \d{3}/.test(cause)) {
      groups['Frontend/API'] += 1;
    } else {
      groups.Other += 1;
    }
  }

  return groups;
}

function generateJsonReport(outPath, meta, results) {
  const summary = buildSummary(results);
  const payload = {
    meta,
    summary,
    results,
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8');
  return summary;
}

function generateCsvReport(outPath, results) {
  const headers = [
    'Test Order',
    'Station Name',
    'Frequency',
    'Location',
    'Station URL',
    'Status',
    'Playback Verified',
    'Playback Duration',
    'Attempts',
    'Stream URL',
    'HTTP Status',
    'Content Type',
    'Failure Reason',
    'Request Failure',
    'Console Error',
    'Page Error',
    'Media Error',
    'Likely Cause',
    'Tested At',
    'Screenshot',
  ];

  const lines = [headers.join(',')];

  for (const r of results) {
    const row = [
      `${r.testOrder}/${r.total}`,
      r.station,
      r.frequency,
      r.location,
      r.stationUrl,
      r.status,
      r.playbackStarted ? 'YES' : 'NO',
      r.playbackDurationSeconds != null ? r.playbackDurationSeconds : '',
      r.attempts,
      r.streamUrl,
      r.httpStatus,
      r.contentType,
      r.status !== 'WORKING' ? r.status : '',
      r.requestFailure,
      (r.consoleErrors || []).join(' | '),
      (r.pageErrors || []).join(' | '),
      r.mediaError ? `${r.mediaError.code}: ${r.mediaError.message || ''}` : '',
      r.likelyCause,
      r.testedAt,
      r.screenshot,
    ].map(csvEscape);
    lines.push(row.join(','));
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function statusBadgeColor(status) {
  return (
    {
      WORKING: '#1a7f37',
      NOT_WORKING: '#d1242f',
      INTERMITTENT: '#bf8700',
      BLOCKED_ENVIRONMENT: '#8250df',
      METADATA_ONLY_NO_STREAM: '#57606a',
      NOT_TESTED: '#57606a',
    }[status] || '#57606a'
  );
}

function generateHtmlReport(outPath, meta, results) {
  const summary = buildSummary(results);
  const failureGroups = buildFailureGroups(results);
  const failedResults = results.filter((r) => r.status !== 'WORKING' && r.status !== 'NOT_TESTED');

  const rowsHtml = results
    .map(
      (r) => `
      <tr>
        <td>${r.testOrder}/${r.total}</td>
        <td>${esc(r.station)}</td>
        <td><span class="badge" style="background:${statusBadgeColor(r.status)}">${r.status}</span></td>
        <td>${r.playbackStarted ? 'YES' : 'NO'}</td>
        <td>${r.httpStatus != null ? r.httpStatus : '—'}</td>
        <td>${esc(r.mediaError ? `${r.mediaError.code}: ${r.mediaError.message || ''}` : r.requestFailure || '—')}</td>
        <td>${r.screenshot ? `<a href="../${esc(r.screenshot)}">screenshot</a>` : '—'}</td>
      </tr>`
    )
    .join('\n');

  const failedHtml = failedResults
    .map(
      (r) => `
      <div class="failed-card">
        <h3>${esc(r.station)} <span class="badge" style="background:${statusBadgeColor(r.status)}">${r.status}</span></h3>
        <table class="evidence">
          <tr><th>Test Order</th><td>${r.testOrder}/${r.total}</td></tr>
          <tr><th>Tested At</th><td>${esc(r.testedAt)}</td></tr>
          <tr><th>Playback Started</th><td>${r.playbackStarted ? 'YES' : 'NO'}</td></tr>
          <tr><th>CurrentTime Before → After</th><td>${r.currentTimeBefore ?? '—'} → ${r.currentTimeAfter ?? '—'}</td></tr>
          <tr><th>Stream URL</th><td>${esc(r.streamUrl || 'Unable to verify')}</td></tr>
          <tr><th>Request URL</th><td>${esc(r.requestUrl || 'Unable to verify')}</td></tr>
          <tr><th>HTTP Status</th><td>${r.httpStatus ?? 'Unable to verify'}</td></tr>
          <tr><th>Content-Type</th><td>${esc(r.contentType || 'Unable to verify')}</td></tr>
          <tr><th>Request Failure</th><td>${esc(r.requestFailure || '—')}</td></tr>
          <tr><th>Console Error</th><td>${esc((r.consoleErrors || []).join(' | ') || '—')}</td></tr>
          <tr><th>Page Error</th><td>${esc((r.pageErrors || []).join(' | ') || '—')}</td></tr>
          <tr><th>Media Error</th><td>${esc(r.mediaError ? `${r.mediaError.code}: ${r.mediaError.message || ''}` : '—')}</td></tr>
          <tr><th>Attempts</th><td>${r.attempts}</td></tr>
          <tr><th>Likely Cause</th><td>${esc(r.likelyCause)}</td></tr>
          <tr><th>Screenshot</th><td>${r.screenshot ? `<a href="../${esc(r.screenshot)}">${esc(r.screenshot)}</a>` : '—'}</td></tr>
        </table>
      </div>`
    )
    .join('\n');

  const serverErrGroupHtml = Object.entries(failureGroups['Stream Server Errors'])
    .map(([code, n]) => `<li>${code}: ${n} radios</li>`)
    .join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Hamro Patro Radio QA Audit</title>
<style>
  body { font-family: -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 0; padding: 2rem; background: #f6f8fa; color: #1f2328; }
  h1 { margin-bottom: 0.25rem; }
  .meta { color: #57606a; margin-bottom: 1.5rem; }
  .meta div { margin: 2px 0; }
  .summary-grid { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 2rem; }
  .summary-card { background: white; border: 1px solid #d0d7de; border-radius: 8px; padding: 12px 18px; min-width: 120px; }
  .summary-card .n { font-size: 1.6rem; font-weight: 700; }
  .summary-card .l { font-size: 0.8rem; color: #57606a; }
  table { border-collapse: collapse; width: 100%; background: white; border: 1px solid #d0d7de; border-radius: 8px; overflow: hidden; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #eaeef2; font-size: 0.9rem; }
  th { background: #f6f8fa; }
  .badge { color: white; border-radius: 12px; padding: 2px 10px; font-size: 0.75rem; font-weight: 600; }
  section { margin-bottom: 2.5rem; }
  .failed-card { background: white; border: 1px solid #d0d7de; border-radius: 8px; padding: 14px 18px; margin-bottom: 14px; }
  .evidence th { width: 220px; background: #fafbfc; }
  .scope-flags { display: flex; gap: 16px; margin-bottom: 1.5rem; }
  .scope-flags div { background: white; border: 1px solid #d0d7de; border-radius: 8px; padding: 10px 14px; }
</style>
</head>
<body>
  <h1>Hamro Patro Radio QA Audit</h1>
  <div class="meta">
    <div><strong>URL:</strong> ${esc(meta.url)}</div>
    <div><strong>Test date/time:</strong> ${esc(meta.testedAt)}</div>
    <div><strong>Browser:</strong> ${esc(meta.browser)}</div>
    <div><strong>Testing scope:</strong> ${esc(meta.testingScope)}</div>
    <div><strong>Testing order:</strong> ${esc(meta.testingOrder)}</div>
  </div>

  <div class="scope-flags">
    <div><strong>Top Radios:</strong> EXCLUDED</div>
    <div><strong>All Section:</strong> TESTED</div>
    <div><strong>Testing Order:</strong> BOTTOM → TOP</div>
  </div>

  <section>
    <h2>Summary</h2>
    <div class="summary-grid">
      <div class="summary-card"><div class="n">${summary.total}</div><div class="l">Total Radios</div></div>
      <div class="summary-card"><div class="n">${summary.tested}</div><div class="l">Tested</div></div>
      <div class="summary-card"><div class="n">${summary.WORKING}</div><div class="l">Working</div></div>
      <div class="summary-card"><div class="n">${summary.NOT_WORKING}</div><div class="l">Not Working</div></div>
      <div class="summary-card"><div class="n">${summary.INTERMITTENT}</div><div class="l">Intermittent</div></div>
      <div class="summary-card"><div class="n">${summary.BLOCKED_ENVIRONMENT}</div><div class="l">Blocked Environment</div></div>
      <div class="summary-card"><div class="n">${summary.METADATA_ONLY_NO_STREAM}</div><div class="l">Metadata Only</div></div>
      <div class="summary-card"><div class="n">${summary.NOT_TESTED}</div><div class="l">Not Tested</div></div>
    </div>
  </section>

  <section>
    <h2>Radio Results</h2>
    <table>
      <thead>
        <tr><th>Order</th><th>Radio</th><th>Status</th><th>Playback</th><th>HTTP Status</th><th>Error</th><th>Screenshot</th></tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
  </section>

  <section>
    <h2>Failed Radios</h2>
    ${failedHtml || '<p>No failed radios recorded.</p>'}
  </section>

  <section>
    <h2>Failure Summary</h2>
    <div class="failed-card">
      <strong>Stream Server Errors</strong>
      <ul>${serverErrGroupHtml || '<li>None</li>'}</ul>
      <strong>Missing Stream:</strong> ${failureGroups['Missing Stream']} radios<br/>
      <strong>CORS:</strong> ${failureGroups.CORS} radios<br/>
      <strong>Media Decode:</strong> ${failureGroups['Media Decode']} radios<br/>
      <strong>Network Timeout:</strong> ${failureGroups['Network Timeout']} radios<br/>
      <strong>Frontend/API:</strong> ${failureGroups['Frontend/API']} radios<br/>
      <strong>Other:</strong> ${failureGroups.Other} radios
    </div>
  </section>
</body>
</html>`;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html, 'utf8');
}

module.exports = { generateJsonReport, generateCsvReport, generateHtmlReport, buildSummary, buildFailureGroups };
