/**
 * Autonomous Job Scan Engine with Overlap Lock & 3-Hour Scheduler
 * Integrated with URL-First Discovery (`agents/discovery-agent.js`) & Agent 5 (`agents/url-verifier-agent.js`)
 * 
 * Capabilities:
 * - Discovers REAL single-vacancy URLs from search indexes + live open job APIs (zero synthetic templates)
 * - Enforces Agent 5 verification (drops search pages, dead 404s, expired posts, and unindexed blocks)
 * - .scan.lock file guard with 30-minute auto-expiration
 * - Idempotent history tracking (never overwrites user status or notes)
 * - Atomic persistence to both data/ and public/data/
 */

const fs = require('fs');
const path = require('path');
const { discoverAndRankJobs } = require('./connectors/portal-connectors');
const historyManager = require('./history-manager');
const { DATA_DIR } = require('./utils/storage');

const BASE_DIR = __dirname;
const LOCK_FILE = path.join(BASE_DIR, '.scan.lock');
const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const LOCK_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes expiration

function acquireLock() {
  if (fs.existsSync(LOCK_FILE)) {
    try {
      const lockData = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
      const age = Date.now() - (lockData.startTime || 0);

      if (age < LOCK_TIMEOUT_MS) {
        console.warn(`[SCAN LOCK] Scan currently in progress (PID: ${lockData.pid}, age: ${Math.round(age / 1000)}s). Aborting overlap.`);
        return false;
      } else {
        console.warn(`[SCAN LOCK] Previous lock expired after ${Math.round(age / 60000)}m (>30m limit). Breaking stale lock.`);
      }
    } catch (e) {
      console.warn(`[SCAN LOCK] Corrupt lock file detected. Resetting lock.`);
    }
  }

  try {
    fs.writeFileSync(LOCK_FILE, JSON.stringify({
      pid: process.pid,
      startTime: Date.now(),
      isoTime: new Date().toISOString()
    }, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error(`[SCAN LOCK] Failed to acquire lock:`, err.message);
    return false;
  }
}

function releaseLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      fs.unlinkSync(LOCK_FILE);
      console.log(`[SCAN LOCK] Lock successfully released.`);
    }
  } catch (err) {
    console.error(`[SCAN LOCK] Error releasing lock:`, err.message);
  }
}

function isScanNeeded() {
  if (!fs.existsSync(JOBS_FILE)) return true;

  try {
    const stats = fs.statSync(JOBS_FILE);
    const ageMs = Date.now() - stats.mtimeMs;
    const threeHoursMs = 3 * 60 * 60 * 1000;

    if (ageMs > threeHoursMs) {
      console.log(`[STARTUP CHECK] data/jobs.json is older than 3 hours (${Math.round(ageMs / 3600000 * 10) / 10}h). Triggering immediate scan.`);
      return true;
    }

    const content = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
    if (!Array.isArray(content) || content.length === 0) {
      console.log(`[STARTUP CHECK] data/jobs.json is empty. Triggering immediate scan.`);
      return true;
    }

    return false;
  } catch (e) {
    return true;
  }
}

async function runJobScan(force = false, options = {}) {
  if (!force && !acquireLock()) {
    return { success: false, reason: 'LOCKED', message: 'Scan already in progress' };
  }

  const startTime = Date.now();
  const scanDate = new Date().toISOString().split('T')[0];
  console.log(`\n========================================================================`);
  console.log(`🚀 [SCAN START] URL-First Job Discovery & Agent 5 Verification (${scanDate})`);
  console.log(`⏰ Timestamp: ${new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })} IST`);
  console.log(`========================================================================`);

  try {
    // 1. Discover real URLs, verify through Agent 5, filter <= 30d, and score
    const discoveryResult = await discoverAndRankJobs(new Date(), options);

    // 2. Record verified jobs & rejected audit trail atomically in history & jobs.json
    const scanSummary = historyManager.recordDailyScan(
      discoveryResult.allEligible,
      scanDate,
      discoveryResult.rejectedJobs || []
    );

    const elapsedSec = Math.round((Date.now() - startTime) / 100) / 10;
    const counts = scanSummary.cityCounts || { Coimbatore: 0, Chennai: 0, Bengaluru: 0 };
    console.log(`✅ [SCAN COMPLETE] Successfully updated Top ${scanSummary.top20Jobs.length} Real Verified Jobs in ${elapsedSec}s!`);
    console.log(`📍 City Summary -> Coimbatore: ${counts.Coimbatore} | Chennai: ${counts.Chennai} | Bengaluru: ${counts.Bengaluru}`);
    console.log(`📊 Tracked in Master History: ${scanSummary.totalTracked} jobs`);
    console.log(`🛡️  Rejected / LOCATION_MISMATCH Logged to Audit: ${scanSummary.totalRejectedLogged || 0}`);
    console.log(`🆕 Newly Discovered: ${scanSummary.newlyAdded} | Existing Refreshed: ${scanSummary.updatedExisting}`);

    return {
      success: true,
      top20Jobs: scanSummary.top20Jobs,
      cityCounts: counts,
      totalTracked: scanSummary.totalTracked,
      totalRejectedLogged: scanSummary.totalRejectedLogged || 0,
      newlyAdded: scanSummary.newlyAdded,
      updatedExisting: scanSummary.updatedExisting,
      scanDate,
      durationSeconds: elapsedSec
    };
  } catch (err) {
    console.error(`❌ [SCAN ERROR] Pipeline failed:`, err);
    throw err;
  } finally {
    if (!force) {
      releaseLock();
    }
  }
}

if (require.main === module) {
  runJobScan(process.argv.includes('--force'))
    .then(res => {
      console.log(`\nExecution finished with status: ${res.success ? 'SUCCESS' : 'FAILED'}`);
      process.exit(0);
    })
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = {
  runJobScan,
  acquireLock,
  releaseLock,
  isScanNeeded,
  LOCK_FILE,
  LOCK_TIMEOUT_MS
};
