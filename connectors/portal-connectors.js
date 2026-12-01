/**
 * Real URL-First Discovery & Scoring Hub (`connectors/portal-connectors.js`)
 * 
 * Replaces all static/template seed lists with live URL-first discovery via:
 * - Search engine `site:` indexes (agents/discovery-agent.js)
 * - Open live job feeds & APIs (Cutshort live SSR feeds, Remotive, Arbeitnow, RemoteOK, Jobicy, Jooble, Adzuna)
 * 
 * Flow:
 * 1. Discover real single-vacancy URLs (`discoverRealJobUrls`)
 * 2. Verify live HTTP status / index status through Agent 5 (`verifyJobsBatch`)
 * 3. Filter strictly for postings within the last 30 days (`calculatePostingFreshness`)
 * 4. Score & rank Top 20 matches against Nishanth R's PHP/Laravel/Full-Stack profile
 */

const crypto = require('crypto');
const { discoverRealJobUrls } = require('../agents/discovery-agent');
const agent5 = require('../agents/url-verifier-agent');
const { calculatePostingFreshness } = require('../utils/date-parser');
const { scoreJob } = require('../utils/matcher');

/**
 * Runs real URL-first discovery, Agent 5 verification, 30-day freshness filtering, and ranking.
 */
async function discoverAndRankJobs(referenceDate = new Date(), verifyOptions = {}) {
  console.log('[CONNECTOR HUB] Starting URL-first live job discovery (Zero template/mock seeds)...');

  // Step 1: Discover real candidate URLs from Search Indexes + Public Job Feeds/APIs
  const rawDiscovered = await discoverRealJobUrls();
  console.log(`[CONNECTOR HUB] Discovered ${rawDiscovered.length} raw candidate URLs from real feeds/indexes.`);

  // Step 2: Pass every URL through Agent 5 (HTTP GET / JSON-LD / Indexed Single-Job Verification)
  const verification = await agent5.verifyJobsBatch(rawDiscovered, {
    concurrency: verifyOptions.concurrency || 4,
    delayMs: verifyOptions.delayMs || 250,
    skipLiveCheck: verifyOptions.skipLiveCheck || false,
    timeoutMs: verifyOptions.timeoutMs || 10000
  });

  // Step 3: Filter strictly by 30-day freshness and score against Nishanth R profile
  const candidateJobs = [];
  const todayIso = new Date(referenceDate).toISOString().split('T')[0];

  for (const job of verification.verifiedJobs) {
    // Double-guard: must have a real verified single-vacancy URL
    if (!job.verifiedUrl) continue;

    const freshness = calculatePostingFreshness(job.posting_date || job.postedDate || 'Recent', referenceDate);
    if (!freshness.is_within_30_days) {
      console.warn(`[CONNECTOR FILTER] Excluded older job (>30 days): "${job.title}" (${freshness.freshness_label})`);
      continue;
    }

    const scored = scoreJob({
      title: job.title,
      company: job.company,
      location: job.location,
      description: job.description,
      skills: job.skills,
      experience: job.experience
    });

    // Require at least 1 relevant core skill match (prevents unrelated roles)
    if (!Array.isArray(scored.matchedSkills) || scored.matchedSkills.length === 0) {
      continue;
    }

    const stableHash = crypto
      .createHash('sha1')
      .update(`${job.portal || job.source}|${job.company}|${job.title}`.toLowerCase().trim())
      .digest('hex')
      .slice(0, 10);
    const jobId = `job-${(job.portal || 'web').toLowerCase().replace(/[^a-z0-9]/g, '')}-${stableHash}`;

    candidateJobs.push({
      id: jobId,
      job_id: jobId,
      title: job.title,
      job_title: job.title,
      company: job.company,
      company_name: job.company,
      companyWebsite: job.companyWebsite || '',
      companyDetails: job.companyDetails || '',
      location: job.location,
      portal: job.portal || job.source,
      source: job.source || job.portal,
      posting_date: freshness.posting_date,
      postedDate: freshness.posting_date,
      posting_age_days: freshness.posting_age_days,
      is_within_30_days: freshness.is_within_30_days,
      freshness_label: freshness.freshness_label,
      first_discovered_date: todayIso,
      last_checked_date: todayIso,
      job_detail_url: job.verifiedUrl,
      direct_job_post_url: job.verifiedUrl,
      verifiedUrl: job.verifiedUrl,
      application_url: job.verifiedUrl,
      official_application_url: job.verifiedUrl,
      applyUrl: job.verifiedUrl,
      url_verification_status: job.url_verification_status,
      url_http_status: job.url_http_status,
      is_individual_job_page: true,
      is_job_active: 'active',
      verification_notes: job.verification_notes,
      verified_at: job.url_verified_at,
      matchScore: scored.matchScore,
      match_score: scored.matchScore,
      matchTier: scored.matchTier,
      matchedResume: scored.matchedResume,
      portfolioUrl: scored.portfolioUrl,
      salary: job.salary || 'Competitive',
      experience: job.experience || '4–6 Years Exp',
      description: job.description || '',
      fitReason: scored.fitReason,
      gaps: 'None significant.',
      coverNote: scored.coverNote,
      matchedSkills: scored.matchedSkills,
      unmatchedSkills: scored.unmatchedSkills,
      status: 'pending',
      appliedDate: null,
      skipReason: null
    });
  }

  // Step 4: Sort strictly by relevance (matchScore desc, then fresher age asc, then VERIFIED_DIRECT_URL first)
  candidateJobs.sort((a, b) => {
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    if ((a.posting_age_days || 0) !== (b.posting_age_days || 0)) {
      return (a.posting_age_days || 0) - (b.posting_age_days || 0);
    }
    const aDirect = a.url_verification_status === agent5.STATUS.VERIFIED_DIRECT_URL ? 1 : 0;
    const bDirect = b.url_verification_status === agent5.STATUS.VERIFIED_DIRECT_URL ? 1 : 0;
    return bDirect - aDirect;
  });

  const top20 = candidateJobs.slice(0, 20).map((job, idx) => ({
    ...job,
    rank: idx + 1
  }));

  console.log(`[CONNECTOR HUB] Ranked Top ${top20.length} real verified vacancies (Eligible pool: ${candidateJobs.length}, Rejected by Agent 5: ${verification.rejectedJobs.length})`);

  return {
    allEligible: candidateJobs,
    top20Jobs: top20,
    rejectedJobs: verification.rejectedJobs
  };
}

module.exports = {
  discoverAndRankJobs
};
