const agent1 = require('./agent1-harvester');
const historyManager = require('./history-manager');
const agent5 = require('./agent5-verifier');
const { runJobScan } = require('./scanner');
const { syncJobsAndHistory, writeJSONAtomic, DATA_DIR, PUBLIC_DATA_DIR, HISTORY_SNAPSHOTS_DIR } = require('./utils/storage');
const fs = require('fs');
const path = require('path');

const BASE_DIR = __dirname;
const HISTORY_DIR = HISTORY_SNAPSHOTS_DIR;
const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

function readJSON(file, fallback = {}) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return fallback;
  }
}

// Format IST Date & Time
function getISTDate() {
  const now = new Date();
  const istOffset = 5.5 * 60 * 60 * 1000;
  const istTime = new Date(now.getTime() + istOffset);
  return {
    iso: istTime.toISOString(),
    dateStr: istTime.toISOString().split('T')[0],
    hours: istTime.getUTCHours(),
    minutes: istTime.getUTCMinutes()
  };
}

// Generate / Fetch Fresh Job Listings
async function scanPortals(config) {
  const result = await runJobScan(true);
  return result.top20Jobs || readJSON(JOBS_FILE, []);
}

// Email Dispatch Simulator / Notification Logger
function dispatchEmailAlert(type, subject, content, config) {
  const timestamp = new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" });
  console.log(`\n========================================================================`);
  console.log(`📧 [EMAIL SENT TO: ${config.recipientEmail || 'r.nishanth2004@gmail.com'}]`);
  console.log(`⏰ IST Time: ${timestamp}`);
  console.log(`📌 Type: ${type}`);
  console.log(`📝 Subject: ${subject}`);
  console.log(`🔗 Dashboard: ${config.gitPagesUrl || 'https://nishanth0303.github.io/job-hunter-auto-apply'}`);
  console.log(`📄 Details:\n${content}`);
  console.log(`========================================================================\n`);

  // Log to history log
  const logFile = path.join(HISTORY_DIR, 'email-dispatches.log');
  const logEntry = `[${timestamp}] [${type}] ${subject} -> To: ${config.recipientEmail}\n`;
  fs.appendFileSync(logFile, logEntry);
}

// 1. Morning 06:00 AM Full Digest Execution
async function runMorningDigest() {
  const config = readJSON(CONFIG_FILE);
  const ist = getISTDate();
  console.log(`[06:00 AM TRIGGER] Running full morning job digest for ${ist.dateStr}...`);

  const jobs = await scanPortals(config);

  const top3 = jobs.slice(0, 3).map(j => `  #${j.rank} [${j.matchScore}%] ${j.title} at ${j.company} (${j.source}) - ${j.location}`).join('\n');
  const subject = `🌅 6:00 AM Morning Job Hunt Digest: Top 20 Ranked Jobs for Nishanth R (${ist.dateStr})`;
  const body = `Good Morning Nishanth!\n\nHere is your daily Top 20 ranked job matches for Coimbatore, Chennai, Bangalore, and Remote India:\n\nTOP PICKS TODAY:\n${top3}\n\n... plus 17 more high-match opportunities ranked in your dashboard!\n\nReview & 1-Click Auto-Apply directly here:\n${config.gitPagesUrl || 'https://nishanth0303.github.io/job-hunter-auto-apply'}`;

  dispatchEmailAlert('6:00 AM MORNING DIGEST', subject, body, config);
}

// 2. Every 3 Hours Track & Real-Time Alert Check
async function runThreeHourTracker() {
  const config = readJSON(CONFIG_FILE);
  const ist = getISTDate();
  console.log(`[3-HOUR TRACKER] Tracking fresh job posts in Coimbatore / Chennai / Bangalore / Remote across all 8 portals (Top 20 Ranking)...`);

  const jobs = await scanPortals(config);

  // Check for high-match jobs (>= 90%)
  const highMatches = jobs.filter(j => j.matchScore >= (config.scheduleConfig?.instantAlertThreshold || 90));

  if (highMatches.length > 0) {
    const topJob = highMatches[0];
    const subject = `🎯 [3-Hour Alert] High-Match Job Found: ${topJob.title} at ${topJob.company} (${topJob.matchScore}% Match on ${topJob.source})`;
    const body = `Hello Nishanth,\n\nA fresh high-match role matching your 5 years PHP, Laravel 10, CodeIgniter, and MySQL skills has been detected:\n\nRole: ${topJob.title}\nCompany: ${topJob.company}\nLocation: ${topJob.location}\nPortal: ${topJob.source}\nMatch: ${topJob.matchScore}%\nSuggested Resume: ${topJob.matchedResume}\n\nWhy You Fit:\n${topJob.fitReason}\n\nReview and 1-Click Apply directly:\n${config.gitPagesUrl || 'https://nishanth0303.github.io/job-hunter-auto-apply'}?review=${topJob.id}`;

    dispatchEmailAlert('3-HOUR TRACKER ALERT', subject, body, config);
  }
}

// Main Execution
const isRunNow = process.argv.includes('--run-now');
const isMorningOnly = process.argv.includes('--morning');

if (isRunNow) {
  (async () => {
    await runMorningDigest();
    await runThreeHourTracker();
    process.exit(0);
  })();
} else if (isMorningOnly) {
  (async () => {
    await runMorningDigest();
    process.exit(0);
  })();
} else {
  // Background Daemon Loop (checks time every minute)
  console.log(`========================================================================`);
  console.log(`🤖 Job Hunter 24/7 Automated Daemon Started!`);
  console.log(`⏰ Schedule: 6:00 AM IST Morning Digest + Every 3 Hours Tracking`);
  console.log(`📍 Locations: Coimbatore, Chennai, Bangalore, Remote (Inside India)`);
  console.log(`📧 Target Email: r.nishanth2004@gmail.com`);
  console.log(`========================================================================`);

  let lastMorningDate = '';
  let lastTrackHour = -1;

  setInterval(async () => {
    const ist = getISTDate();

    // 1. Check for 6:00 AM IST Morning Run
    if (ist.hours === 6 && ist.minutes === 0 && lastMorningDate !== ist.dateStr) {
      lastMorningDate = ist.dateStr;
      await runMorningDigest();
    }

    // 2. Check for Every 3 Hours Run (9:00, 12:00, 15:00, 18:00, 21:00)
    if (ist.hours % 3 === 0 && ist.minutes === 0 && lastTrackHour !== ist.hours && ist.hours !== 6) {
      lastTrackHour = ist.hours;
      await runThreeHourTracker();
    }
  }, 60000);
}
