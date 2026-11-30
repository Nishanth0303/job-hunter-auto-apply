/**
 * Autonomous Job Scan Engine with Overlap Lock & 3-Hour Scheduler
 * Integrated with Agent 5: Direct Vacancy URL & Redirect Verifier
 * 
 * Capabilities:
 * - Discovers live vacancies across all 8 Indian tech portals
 * - Passes all candidates through Agent 5 URL & Redirect Verifier
 * - .scan.lock file guard with 30-minute auto-expiration
 * - Idempotent history tracking (never overwrites user status or notes)
 * - Atomic persistence to both data/ and public/data/
 */

const fs = require('fs');
const path = require('path');
const { discoverAndRankJobs } = require('./connectors/portal-connectors');
const agent1 = require('./agent1-harvester');
const agent5 = require('./agents/url-verifier-agent');
const historyManager = require('./history-manager');
const { syncJobsAndHistory, DATA_DIR, PUBLIC_DATA_DIR } = require('./utils/storage');

const BASE_DIR = __dirname;
const LOCK_FILE = path.join(BASE_DIR, '.scan.lock');
const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const LOCK_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes expiration

/**
 * Attempts to acquire the file lock
 */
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

/**
 * Releases the file lock
 */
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

/**
 * Checks if jobs.json is missing, empty, or older than 3 hours
 */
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

/**
 * Executes a full scan across all 8 portals, verifies direct URLs through Agent 5,
 * parses dates, filters <= 30 days, scores & ranks Top 20, and persists atomically.
 */
async function runJobScan(force = false, options = {}) {
  if (!force && !acquireLock()) {
    return { success: false, reason: 'LOCKED', message: 'Scan already in progress' };
  }

  const startTime = Date.now();
  const scanDate = new Date().toISOString().split('T')[0];
  console.log(`\n========================================================================`);
  console.log(`🚀 [SCAN START] Multi-Portal Job Discovery with Agent 5 Verification (${scanDate})`);
  console.log(`⏰ Timestamp: ${new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })} IST`);
  console.log(`========================================================================`);

  try {
    // 1. Run multi-portal discovery across all 8 portals
    const portalResult = await discoverAndRankJobs(new Date());

    // 2. Also harvest curated local tech vacancies from Agent 1
    const agent1Jobs = agent1.harvestFreshJobs(scanDate);

    // 3. Combine candidate pool
    const rawCandidates = [...portalResult.allEligible, ...agent1Jobs];
    console.log(`[SCAN AGGREGATOR] Verifying ${rawCandidates.length} candidate URLs through Agent 5...`);

    // 4. Verify candidate URLs through Agent 5 with controlled concurrency
    const verification = await agent5.verifyJobsBatch(rawCandidates, {
      concurrency: options.concurrency || 3,
      delayMs: options.delayMs || 300,
      skipLiveCheck: options.skipLiveCheck || false
    });

    console.log(`[SCAN AGGREGATOR] Agent 5 Approved: ${verification.verifiedJobs.length} | Rejected: ${verification.rejectedJobs.length}`);

    // 5. Record and rank in history (idempotent, preserving applied/skipped statuses; logs rejected)
    const scanSummary = historyManager.recordDailyScan(
      verification.verifiedJobs,
      scanDate,
      verification.rejectedJobs
    );

    const elapsedSec = Math.round((Date.now() - startTime) / 100) / 10;
    console.log(`✅ [SCAN COMPLETE] Successfully updated Top ${scanSummary.top20Jobs.length} Ranked Jobs in ${elapsedSec}s!`);
    console.log(`📊 Tracked in Master History: ${scanSummary.totalTracked} jobs`);
    console.log(`🛡️  Rejected URLs Logged to Audit: ${scanSummary.totalRejectedLogged || 0}`);
    console.log(`🆕 Newly Discovered: ${scanSummary.newlyAdded} | Existing Refreshed: ${scanSummary.updatedExisting}`);

    return {
      success: true,
      top20Jobs: scanSummary.top20Jobs,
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

// Standalone execution support: node scanner.js --run-now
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
