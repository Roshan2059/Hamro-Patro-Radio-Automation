'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const { NetworkMonitor } = require('./network-monitor');
const { discoverAllSectionRadios } = require('./discovery');
const { testStationPlayback } = require('./playback-tester');
const { generateJsonReport, generateCsvReport, generateHtmlReport } = require('./report-generator');
const { nowIso } = require('./utils');

const ROOT = path.join(__dirname, '..');
const REPORTS_DIR = path.join(ROOT, 'reports');
const LOGS_DIR = path.join(ROOT, 'logs');
const SCREENSHOTS_DIR = path.join(ROOT, 'artifacts', 'screenshots');
const TARGET_URL = 'https://www.hamropatro.com/en/radio';

const HEADLESS = process.env.HEADLESS !== 'false'; // default headless; set HEADLESS=false to watch it run

function log(...args) {
  const line = args.join(' ');
  console.log(line);
  fs.appendFileSync(path.join(LOGS_DIR, 'console.log'), `[${nowIso()}] ${line}\n`, 'utf8');
}

function printStationProgressHeader(index, total, name) {
  log(`\n[${index}/${total}] Testing: ${name}`);
}

function printStationProgressResult(r) {
  log('Radio Button:');
  log('FOUND');
  log('Action:');
  log('CLICKED');
  log('Playback:');
  log(r.playbackStarted ? 'STARTED' : 'FAILED');
  if (r.playbackStarted) {
    log('Audio:');
    log('VERIFIED');
    log('CurrentTime:');
    log(`${r.currentTimeBefore ?? 0} → ${r.currentTimeAfter ?? 0}`);
  }
  log('HTTP:');
  log(String(r.httpStatus != null ? r.httpStatus : 'Unable to verify'));
  if (r.status !== 'WORKING') {
    log('Error:');
    log(r.mediaError ? `${r.mediaError.code}: ${r.mediaError.message || ''}` : r.requestFailure || r.likelyCause || 'Unable to verify');
  }
  log('Result:');
  log(r.status);
}

async function main() {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(LOGS_DIR, 'console.log'), '', 'utf8');

  log('========================================');
  log('HAMRO PATRO RADIO QA AUDIT — starting');
  log('========================================');

  const browser = await chromium.launch({ headless: HEADLESS });
  const context = await browser.newContext();
  const page = await context.newPage();

  // Rolling buffers for console/page errors, timestamped so we can slice a
  // window per station attempt.
  const consoleErrorLog = [];
  const pageErrorLog = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      consoleErrorLog.push({ ts: Date.now(), text });
      fs.appendFileSync(path.join(LOGS_DIR, 'console.log'), `[console.error] ${text}\n`, 'utf8');
    }
  });
  page.on('pageerror', (err) => {
    const text = err && err.message ? err.message : String(err);
    pageErrorLog.push({ ts: Date.now(), text });
    fs.appendFileSync(path.join(LOGS_DIR, 'console.log'), `[pageerror] ${text}\n`, 'utf8');
  });

  const getConsoleErrorsSince = (from, to) =>
    consoleErrorLog.filter((e) => e.ts >= from && e.ts <= to).map((e) => e.text);
  const getPageErrorsSince = (from, to) => pageErrorLog.filter((e) => e.ts >= from && e.ts <= to).map((e) => e.text);

  const networkMonitor = new NetworkMonitor(page, LOGS_DIR);

  const results = [];

  try {
    log(`Navigating to ${TARGET_URL} ...`);
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(2000);

    const discovered = await discoverAllSectionRadios(page, { log });

    if (!discovered.length) {
      log('No All-section radios were discovered. Exiting without generating a populated report.');
    }

    // Reverse discovered (top-to-bottom DOM order) so testing runs bottom -> top.
    const testingOrder = [...discovered].reverse();

    log('\n========================================');
    log('ALL RADIO INVENTORY');
    log('========================================\n');
    log(`Total radios discovered: ${testingOrder.length}\n`);
    log('Testing order:\n');
    testingOrder.forEach((s, i) => log(`${i + 1}. ${s.name}`));
    log('\nTop Radios tested: 0');
    log('========================================\n');

    for (let i = 0; i < testingOrder.length; i++) {
      const station = testingOrder[i];
      const order = i + 1;
      printStationProgressHeader(order, testingOrder.length, station.name);

      let result;
      try {
        result = await testStationPlayback(page, station, {
          networkMonitor,
          screenshotsDir: SCREENSHOTS_DIR,
          testOrder: order,
          total: testingOrder.length,
          log,
          getConsoleErrorsSince,
          getPageErrorsSince,
        });
      } catch (err) {
        result = {
          station: station.name,
          frequency: station.frequency,
          location: station.location,
          stationUrl: station.stationUrl,
          testOrder: order,
          total: testingOrder.length,
          status: 'NOT_TESTED',
          playbackStarted: false,
          currentTimeBefore: null,
          currentTimeAfter: null,
          streamUrl: null,
          requestUrl: null,
          httpStatus: null,
          contentType: null,
          requestFailure: `Unhandled test error: ${err.message}`,
          consoleErrors: [],
          pageErrors: [],
          mediaError: null,
          attempts: 0,
          likelyCause: `Unable to verify — test threw an exception: ${err.message}`,
          screenshot: null,
          testedAt: nowIso(),
          playbackDurationSeconds: null,
        };
        log(`Unhandled error while testing "${station.name}": ${err.message}`);
      }

      results.push(result);
      printStationProgressResult(result);

      // Ensure nothing keeps playing before moving to the next station.
      await page.evaluate(() => {
        document.querySelectorAll('audio, video').forEach((el) => {
          try {
            el.pause();
          } catch (_) {}
        });
      }).catch(() => {});

      await page.waitForTimeout(500);
    }
  } finally {
    networkMonitor.dispose();
    await browser.close();
  }

  const meta = {
    url: TARGET_URL,
    testedAt: nowIso(),
    browser: 'Chromium (Playwright)',
    testingScope: 'All section only (Top Radios excluded)',
    testingOrder: 'Bottom → Top (reversed DOM order)',
  };

  const summary = generateJsonReport(path.join(REPORTS_DIR, 'radio-test-results.json'), meta, results);
  generateCsvReport(path.join(REPORTS_DIR, 'radio-test-results.csv'), results);
  generateHtmlReport(path.join(REPORTS_DIR, 'radio-test-report.html'), meta, results);

  log('\n========================================');
  log('HAMRO PATRO RADIO QA SUMMARY');
  log('========================================\n');
  log(`Total All-section radios: ${summary.total}\n`);
  log(`Tested: ${summary.tested}\n`);
  log(`Working: ${summary.WORKING}`);
  log(`Not Working: ${summary.NOT_WORKING}`);
  log(`Intermittent: ${summary.INTERMITTENT}`);
  log(`Blocked Environment: ${summary.BLOCKED_ENVIRONMENT}`);
  log(`Metadata Only: ${summary.METADATA_ONLY_NO_STREAM}`);
  log(`Not Tested: ${summary.NOT_TESTED}\n`);
  log('Top Radios Tested: 0\n');
  log('========================================\n');
  log('Reports:\n');
  log('reports/radio-test-report.html');
  log('reports/radio-test-results.csv');
  log('reports/radio-test-results.json\n');
  log('Screenshots:\n');
  log('artifacts/screenshots/\n');
  log('========================================');
}

main().catch((err) => {
  console.error('FATAL ERROR:', err);
  process.exit(1);
});
