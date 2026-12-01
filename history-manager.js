/**
 * Job History & Freshness Manager
 * 
 * Enforces:
 * 1. Strict 30-day posting date filter. Excludes jobs older than 30 days from Top 20.
 * 2. Permanent JSON storage in `data/job_history.json` and `public/data/job_history.json`.
 * 3. Robust deduplication by canonical URL, job_id, and company+title.
 * 4. Idempotency: Preservation of user application statuses (Pending, Applied, Interview, Skipped) and notes.
 * 5. Rejection audit log storage for invalid, dead, or expired job URLs.
 * 6. Selection and ranking of Top 20 verified eligible matching jobs for the live dashboard.
 * 7. Atomic file writes to prevent data corruption.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const agent5 = require('./agents/url-verifier-agent');
const { calculatePostingFreshness } = require('./utils/date-parser');
const { isAllowedLocation, summarizeCities } = require('./utils/location-filter');
const { evaluateRoleFit } = require('./utils/role-filter');
const { scoreJob, MIN_MATCH_SCORE } = require('./utils/matcher');
const { writeJSONAtomic, syncJobsAndHistory, DATA_DIR, PUBLIC_DATA_DIR, HISTORY_SNAPSHOTS_DIR } = require('./utils/storage');

const HISTORY_FILE = path.join(DATA_DIR, 'job_history.json');
const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');

function readJSON(file, fallback = {}) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return fallback;
  }
}

/**
 * Normalizes a URL for duplicate detection
 */
function normalizeUrl(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete('ref');
    parsed.searchParams.delete('utm_source');
    parsed.searchParams.delete('utm_medium');
    parsed.searchParams.delete('utm_campaign');
    parsed.searchParams.delete('trackingId');
    return (parsed.origin + parsed.pathname).toLowerCase().replace(/\/+$/, '');
  } catch (e) {
    return url.toLowerCase().trim().replace(/\/+$/, '');
  }
}

/**
 * Generates duplicate detection keys for a job
 */
function getJobDeduplicationKeys(job) {
  const keys = [];
  const jobId = job.job_id || job.id;
  if (jobId) {
    keys.push(`id:${jobId.toString().toLowerCase().trim()}`);
  }
  const directUrl = job.verifiedUrl || job.job_detail_url || job.direct_job_post_url || job.applyUrl;
  if (directUrl && directUrl !== '#') {
    keys.push(`url:${normalizeUrl(directUrl)}`);
  }
  const company = (job.company || job.company_name || '').toLowerCase().trim();
  const title = (job.job_title || job.title || '').toLowerCase().trim();
  if (company && title) {
    keys.push(`comp_title:${company}_${title}`);
  }
  return keys;
}

/**
 * Normalizes a job record to guarantee bidirectional field availability
 */
function normalizeJobObject(j, scanDate = new Date().toISOString().split('T')[0]) {
  const freshness = calculatePostingFreshness(j.posting_date || j.postedDate || 'Today', scanDate);
  const title = j.job_title || j.title || 'PHP Developer';
  const company = j.company || j.company_name || 'Technology Company';
  const portal = j.portal || j.source || 'General';
  const stableHash = crypto
    .createHash('sha1')
    .update(`${portal}|${company}|${title}`.toLowerCase().trim())
    .digest('hex')
    .slice(0, 10);
  const jobId = j.job_id || j.id || `job-${portal.toLowerCase().replace(/[^a-z0-9]/g, '')}-${stableHash}`;
  const directUrl = j.verifiedUrl || j.job_detail_url || j.direct_job_post_url || j.applyUrl || '#';
  const appUrl = j.official_application_url || directUrl;
  const matchScore = j.match_score || j.matchScore || 90;

  return {
    job_id: jobId,
    id: jobId,
    job_title: title,
    title: title,
    company: company,
    company_name: company,
    companyWebsite: j.companyWebsite || '',
    companyDetails: j.companyDetails || '',
    location: j.location || 'Remote / Hybrid',
    portal: portal,
    source: portal,
    posting_date: freshness.posting_date,
    postedDate: freshness.posting_date,
    posting_age_days: freshness.posting_age_days,
    is_within_30_days: freshness.is_within_30_days,
    freshness_label: freshness.freshness_label,
    first_discovered_date: j.first_discovered_date || scanDate,
    last_checked_date: j.last_checked_date || scanDate,
    job_detail_url: directUrl,
    direct_job_post_url: directUrl,
    verifiedUrl: directUrl,
    application_url: appUrl,
    official_application_url: appUrl,
    applyUrl: appUrl,
    recruiterPostUrl: j.recruiterPostUrl || '',
    url_verification_status: j.url_verification_status || 'VERIFIED_DIRECT_URL',
    is_individual_job_page: j.is_individual_job_page !== false,
    is_job_active: j.is_job_active || 'active',
    verification_notes: j.verification_notes || 'Verified individual job post page.',
    match_score: matchScore,
    matchScore: matchScore,
    matchTier: j.matchTier || (matchScore >= 94 ? 'Excellent' : 'Very Good'),
    matchedResume: j.matchedResume || 'PHP / Laravel / CodeIgniter Resume',
    portfolioUrl: j.portfolioUrl || 'https://nishanth0303.github.io/Nishanth-portfolio/php-dev.html',
    salary: j.salary || 'Competitive',
    experience: j.experience || '4–6 Years Exp',
    description: j.description || '',
    fitReason: j.fitReason || '',
    gaps: j.gaps || 'None',
    coverNote: j.coverNote || '',
    matchedSkills: j.matchedSkills || ["PHP", "Laravel 10", "MySQL", "REST APIs"],
    unmatchedSkills: j.unmatchedSkills || ["None"],
    status: j.status || 'pending',
    appliedDate: j.appliedDate || null,
    skipReason: j.skipReason || null,
    rejectReason: j.rejectReason || null,
    rank: j.rank || 1
  };
}

/**
 * Initializes or loads the master job_history.json
 */
function loadJobHistory() {
  const today = new Date().toISOString().split('T')[0];
  let historyData = readJSON(HISTORY_FILE, null);

  if (!historyData || !Array.isArray(historyData.jobs) || historyData.jobs.length === 0) {
    historyData = {
      last_scan_date: today,
      total_jobs_tracked: 0,
      rejected_audit_log: [],
      jobs: []
    };

    const existing = readJSON(JOBS_FILE, []);
    if (Array.isArray(existing) && existing.length > 0) {
      existing.forEach(j => {
        historyData.jobs.push(normalizeJobObject(j, today));
      });
      historyData.total_jobs_tracked = historyData.jobs.length;
      syncJobsAndHistory(existing, historyData, today);
    }
  } else {
    if (!Array.isArray(historyData.rejected_audit_log)) {
      historyData.rejected_audit_log = [];
    }
    // Ensure all records in history have normalized fields
    historyData.jobs = historyData.jobs.map(j => normalizeJobObject(j, historyData.last_scan_date || today));
  }

  return historyData;
}

/**
 * Merges newly discovered / refreshed vacancies into persistent history.
 * Enforces idempotency and status preservation.
 * Captures rejected jobs in history.rejected_audit_log.
 */
function recordDailyScan(discoveredJobs, scanDate = new Date().toISOString().split('T')[0], rejectedJobs = []) {
  const history = loadJobHistory();
  history.last_scan_date = scanDate;

  // 1. Audit log rejected jobs
  if (!Array.isArray(history.rejected_audit_log)) {
    history.rejected_audit_log = [];
  }

  for (const rej of rejectedJobs) {
    const rawUrl = rej.url || rej.applyUrl || rej.originalUrl || '';
    const normUrl = normalizeUrl(rawUrl);
    const exists = history.rejected_audit_log.some(r => normalizeUrl(r.originalUrl) === normUrl && normUrl !== '');

    if (!exists) {
      history.rejected_audit_log.unshift({
        id: rej.id || `rej-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: rej.title || rej.job_title || 'Unknown Role',
        company: rej.company || rej.company_name || 'Unknown Company',
        portal: rej.portal || rej.source || 'General',
        originalUrl: rawUrl,
        status: rej.url_verification_status || 'REJECTED',
        rejectReason: rej.rejectReason || 'Failed verification',
        checkedAt: rej.checkedAt || new Date().toISOString()
      });
    }
  }

  // Cap rejected log at 200 entries
  if (history.rejected_audit_log.length > 200) {
    history.rejected_audit_log = history.rejected_audit_log.slice(0, 200);
  }

  // 2. Build lookup index of existing jobs in history
  const keyToJobIndex = new Map();
  history.jobs.forEach((job, index) => {
    const keys = getJobDeduplicationKeys(job);
    keys.forEach(k => keyToJobIndex.set(k, index));
  });

  let newlyAdded = 0;
  let updatedExisting = 0;

  for (const rawJob of discoveredJobs) {
    // Freshness calculation
    const rawPostDate = rawJob.posting_date || rawJob.postedDate;
    const freshness = calculatePostingFreshness(rawPostDate || 'Today', scanDate);

    const verifiedUrl = rawJob.verifiedUrl || rawJob.direct_job_post_url || rawJob.applyUrl;
    if (!verifiedUrl) continue;

    // Check duplicate
    const incomingKeys = getJobDeduplicationKeys(rawJob);
    let existingIndex = -1;
    for (const k of incomingKeys) {
      if (keyToJobIndex.has(k)) {
        existingIndex = keyToJobIndex.get(k);
        break;
      }
    }

    if (existingIndex >= 0) {
      // PRESERVE FIRST DISCOVERED DATE, STABLE POST TIMESTAMP & USER APPLICATION STATUS
      const existing = history.jobs[existingIndex];
      existing.last_checked_date = scanDate;
      if (!existing.posting_date || existing.posting_age_days !== freshness.posting_age_days) {
        existing.posting_date = freshness.posting_date;
        existing.postedDate = freshness.posting_date;
      }
      existing.posting_age_days = freshness.posting_age_days;
      existing.is_within_30_days = freshness.is_within_30_days;
      existing.freshness_label = freshness.freshness_label;

      // Update URL fields
      existing.job_detail_url = verifiedUrl || existing.job_detail_url;
      existing.direct_job_post_url = verifiedUrl || existing.direct_job_post_url;
      existing.verifiedUrl = verifiedUrl || existing.verifiedUrl;
      existing.application_url = verifiedUrl || existing.application_url;
      existing.official_application_url = verifiedUrl || existing.official_application_url;
      existing.applyUrl = verifiedUrl || existing.applyUrl;
      delete existing.fallbackSearchUrl;
      existing.url_verification_status = rawJob.url_verification_status || existing.url_verification_status || 'VERIFIED_DIRECT_URL';
      existing.is_individual_job_page = true;
      existing.verification_notes = rawJob.verification_notes || existing.verification_notes;

      // IDEMPOTENCY: Status is PRESERVED (Applied, Interview, Skipped, etc. are NEVER overwritten by scan)
      if (rawJob.userUpdatedStatus) {
        existing.status = rawJob.status;
        existing.appliedDate = rawJob.appliedDate;
        existing.skipReason = rawJob.skipReason;
      }

      updatedExisting++;
    } else {
      // INSERT GENUINELY NEW JOB RECORD
      const newJobRecord = normalizeJobObject({
        ...rawJob,
        first_discovered_date: scanDate,
        last_checked_date: scanDate,
        verifiedUrl: verifiedUrl,
        direct_job_post_url: verifiedUrl,
        job_detail_url: verifiedUrl,
        official_application_url: verifiedUrl,
        application_url: verifiedUrl,
        applyUrl: verifiedUrl,
        url_verification_status: rawJob.url_verification_status || 'VERIFIED_DIRECT_URL',
        is_individual_job_page: true,
        is_job_active: rawJob.is_job_active || 'active',
        verification_notes: rawJob.verification_notes || 'Agent 5: Verified direct vacancy URL.'
      }, scanDate);

      const newIndex = history.jobs.push(newJobRecord) - 1;
      const keys = getJobDeduplicationKeys(newJobRecord);
      keys.forEach(k => keyToJobIndex.set(k, newIndex));
      newlyAdded++;
    }
  }

  // Filter existing history jobs strictly through isAllowedLocation(), evaluateRoleFit(), and score >= 75%
  const retainedHistoryJobs = [];
  for (const existingJob of history.jobs) {
    const locOk = isAllowedLocation(existingJob.location || '');
    const roleCheck = evaluateRoleFit(existingJob);
    const reScored = (locOk && roleCheck.isRelevant) ? scoreJob(existingJob) : null;
    const isScoreOk = reScored && reScored.eligible && reScored.matchScore >= MIN_MATCH_SCORE;

    if (!locOk || !roleCheck.isRelevant || !isScoreOk) {
      const rejUrl = existingJob.verifiedUrl || existingJob.direct_job_post_url || existingJob.applyUrl || '';
      const normUrl = normalizeUrl(rejUrl);
      const alreadyLogged = history.rejected_audit_log.some(r => normalizeUrl(r.originalUrl) === normUrl && normUrl !== '');
      const status = !locOk ? 'LOCATION_MISMATCH' : 'IRRELEVANT_STACK';
      const reason = !locOk
        ? `LOCATION_MISMATCH: "${existingJob.location || 'Unspecified'}" is outside Coimbatore, Chennai, or Bengaluru.`
        : (roleCheck.reason || reScored?.rejectReason || `IRRELEVANT_STACK: Score below ${MIN_MATCH_SCORE}% threshold.`);

      if (!alreadyLogged) {
        history.rejected_audit_log.unshift({
          id: existingJob.id || existingJob.job_id || `rej-${Date.now()}`,
          title: existingJob.title || existingJob.job_title || 'Unknown Role',
          company: existingJob.company || existingJob.company_name || 'Unknown Company',
          location: existingJob.location || 'Unspecified',
          portal: existingJob.portal || existingJob.source || 'General',
          originalUrl: rejUrl,
          status,
          rejectReason: reason,
          checkedAt: new Date().toISOString()
        });
      }
      continue;
    }

    // Keep re-evaluated score updated
    existingJob.match_score = reScored.matchScore;
    existingJob.matchScore = reScored.matchScore;
    existingJob.matchTier = reScored.matchTier;
    existingJob.matchedSkills = reScored.matchedSkills;
    retainedHistoryJobs.push(existingJob);
  }
  history.jobs = retainedHistoryJobs;

  // Cap rejected log at 300 entries
  if (history.rejected_audit_log.length > 300) {
    history.rejected_audit_log = history.rejected_audit_log.slice(0, 300);
  }

  history.total_jobs_tracked = history.jobs.length;

  // Filter strictly for eligible jobs: <= 30 days, allowed city, >= 75% relevant stack, verified direct/indexed URL
  const eligibleJobs = history.jobs.filter(j => {
    const isValidStatus = j.url_verification_status === 'VERIFIED_DIRECT_URL' || 
                          j.url_verification_status === 'VERIFIED_REDIRECT' ||
                          j.url_verification_status === 'INDEXED_DIRECT_URL';
    const norm = agent5.normalizeUrl(j.verifiedUrl || j.direct_job_post_url || j.applyUrl || '');
    const isDirectPattern = norm.isValidSyntax && agent5.validateDirectVacancyPattern(norm, j.portal || j.source).isDirect;
    const isTargetCity = isAllowedLocation(j.location || '');
    const isStackValid = evaluateRoleFit(j).isRelevant;
    const hasMinScore = (j.match_score || j.matchScore || 0) >= MIN_MATCH_SCORE;
    const isFresh = j.is_within_30_days === true;
    const isNotRejected = !j.rejectReason;
    return isValidStatus && isDirectPattern && isTargetCity && isStackValid && hasMinScore && isFresh && isNotRejected;
  });

  // Sort eligible jobs by relevance: matchScore desc, then fresher posting age
  eligibleJobs.sort((a, b) => {
    const scoreA = a.match_score || a.matchScore || 0;
    const scoreB = b.match_score || b.matchScore || 0;
    if (scoreB !== scoreA) {
      return scoreB - scoreA;
    }
    return (a.posting_age_days || 0) - (b.posting_age_days || 0);
  });

  // Pick Top 20 best matches
  const top20 = eligibleJobs.slice(0, 20).map((job, idx) => ({
    ...job,
    rank: idx + 1
  }));

  // Save atomically to BOTH data/ and public/data/
  syncJobsAndHistory(top20, history, scanDate);
  const cityCounts = summarizeCities(top20);

  return {
    top20Jobs: top20,
    top50Jobs: top20,
    cityCounts,
    totalTracked: history.total_jobs_tracked,
    totalRejectedLogged: history.rejected_audit_log.length,
    newlyAdded,
    updatedExisting,
    totalEligible30Days: eligibleJobs.length
  };
}

module.exports = {
  calculatePostingFreshness,
  loadJobHistory,
  recordDailyScan,
  getJobDeduplicationKeys,
  normalizeJobObject
};
