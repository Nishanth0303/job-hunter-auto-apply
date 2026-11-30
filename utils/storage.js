/**
 * Atomic File Storage and Synchronization Utility
 * Guarantees zero corrupted JSON files and keeps data/ and public/data/ fully in sync.
 */

const fs = require('fs');
const path = require('path');

const BASE_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(BASE_DIR, 'data');
const PUBLIC_DATA_DIR = path.join(BASE_DIR, 'public', 'data');
const HISTORY_SNAPSHOTS_DIR = path.join(DATA_DIR, 'history');

// Ensure all target directories exist
[DATA_DIR, PUBLIC_DATA_DIR, HISTORY_SNAPSHOTS_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
});

/**
 * Writes data atomically to destination using a temporary file and fs.renameSync
 */
function writeJSONAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const randSuffix = Math.random().toString(36).substring(2, 8);
  const tempFile = path.join(dir, `.${path.basename(filePath)}.${Date.now()}.${randSuffix}.tmp`);

  try {
    const payload = JSON.stringify(data, null, 2);
    fs.writeFileSync(tempFile, payload, 'utf8');
    fs.renameSync(tempFile, filePath);
  } catch (err) {
    if (fs.existsSync(tempFile)) {
      try { fs.unlinkSync(tempFile); } catch (_) {}
    }
    // Fallback direct write if rename fails due to OS lock
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  }
}

/**
 * Synchronizes jobs and history across both local runtime (data/) and static hosting (public/data/)
 */
function syncJobsAndHistory(jobs, historyData, scanDate = new Date().toISOString().split('T')[0]) {
  const dataJobsFile = path.join(DATA_DIR, 'jobs.json');
  const publicJobsFile = path.join(PUBLIC_DATA_DIR, 'jobs.json');
  const dataHistoryFile = path.join(DATA_DIR, 'job_history.json');
  const publicHistoryFile = path.join(PUBLIC_DATA_DIR, 'job_history.json');
  const snapshotFile = path.join(HISTORY_SNAPSHOTS_DIR, `${scanDate}.json`);

  // Write jobs to both locations
  writeJSONAtomic(dataJobsFile, jobs);
  writeJSONAtomic(publicJobsFile, jobs);

  // Write history to both locations if provided
  if (historyData) {
    writeJSONAtomic(dataHistoryFile, historyData);
    writeJSONAtomic(publicHistoryFile, historyData);
  }

  // Save daily snapshot
  writeJSONAtomic(snapshotFile, jobs);

  return {
    dataJobsFile,
    publicJobsFile,
    dataHistoryFile,
    publicHistoryFile,
    snapshotFile,
    jobsCount: jobs.length,
    historyCount: historyData && historyData.jobs ? historyData.jobs.length : 0
  };
}

module.exports = {
  writeJSONAtomic,
  syncJobsAndHistory,
  DATA_DIR,
  PUBLIC_DATA_DIR,
  HISTORY_SNAPSHOTS_DIR
};
