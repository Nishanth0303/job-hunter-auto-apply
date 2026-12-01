/**
 * Real URL-First Discovery & Strict 3-City Scoring Hub (`connectors/portal-connectors.js`)
 * 
 * Flow:
 * 1. Discover real single-vacancy URLs (`discoverRealJobUrls`)
 * 2. Early Location Gate: Disqualify explicitly non-target cities immediately (`LOCATION_MISMATCH`)
 * 3. Verify live HTTP status / JSON-LD metadata through Agent 5 (`verifyJobsBatch`)
 * 4. Hard Mandatory Gate: Enforce `isAllowedLocation(location)` (Coimbatore, Chennai, Bengaluru ONLY)
 *    and 30-day freshness (`calculatePostingFreshness`) BEFORE relevance scoring
 * 5. Score & rank Top 20 verified matches against Nishanth R's profile
 */

const crypto = require('crypto');
const { discoverRealJobUrls } = require('../agents/discovery-agent');
const agent5 = require('../agents/url-verifier-agent');
const { calculatePostingFreshness } = require('../utils/date-parser');
const { isAllowedLocation, classifyTargetCity, summarizeCities } = require('../utils/location-filter');
const { evaluateRoleFit } = require('../utils/role-filter');
const { scoreJob, MIN_MATCH_SCORE } = require('../utils/matcher');

/**
 * Runs real URL-first discovery, Agent 5 verification, strict 3-city gate,
 * 30-day freshness filtering, and relevance ranking.
 */
async function discoverAndRankJobs(referenceDate = new Date(), verifyOptions = {}) {
  console.log('[CONNECTOR HUB] Starting URL-first live job discovery (Strict Cities: Coimbatore, Chennai, Bengaluru)...');

  // Step 1: Discover real candidate URLs from Search Indexes + Public Job Feeds/APIs
  const rawDiscovered = await discoverRealJobUrls();
  console.log(`[CONNECTOR HUB] Discovered ${rawDiscovered.length} raw candidate URLs.`);

  // Step 2: Pre-filter explicitly non-target cities AND non-PHP stacks before HTTP verification,
  // auditing them cleanly as LOCATION_MISMATCH / IRRELEVANT_STACK.
  const preDisqualified = [];
  const toVerify = [];

  for (const raw of rawDiscovered) {
    const loc = (raw.location || '').trim();
    if (loc && loc !== 'Unspecified' && !isAllowedLocation(loc)) {
      preDisqualified.push({
        ...raw,
        url_verification_status: 'LOCATION_MISMATCH',
        rejectReason: `LOCATION_MISMATCH: "${loc}" is outside target cities (Coimbatore, Chennai, Bengaluru).`,
        checkedAt: new Date().toISOString()
      });
      continue;
    }

    const roleCheck = evaluateRoleFit(raw);
    if (!roleCheck.isRelevant) {
      preDisqualified.push({
        ...raw,
        url_verification_status: 'IRRELEVANT_STACK',
        rejectReason: roleCheck.reason,
        checkedAt: new Date().toISOString()
      });
      continue;
    }

    toVerify.push(raw);
  }

  console.log(`[PRE-FILTER GATE] Eligible for Agent 5: ${toVerify.length} | Disqualified (LOCATION_MISMATCH / IRRELEVANT_STACK): ${preDisqualified.length}`);

  // Step 3: Pass candidates through Agent 5 (HTTP GET / JSON-LD / Indexed Single-Job Verification)
  const verification = await agent5.verifyJobsBatch(toVerify, {
    concurrency: verifyOptions.concurrency || 4,
    delayMs: verifyOptions.delayMs || 250,
    skipLiveCheck: verifyOptions.skipLiveCheck || false,
    timeoutMs: verifyOptions.timeoutMs || 10000
  });

  // Step 4: Mandatory Hard Location Gate, Role/Stack Gate & 30-Day Freshness Gate
  const candidateJobs = [];
  const todayIso = new Date(referenceDate).toISOString().split('T')[0];

  for (const job of verification.verifiedJobs) {
    if (!job.verifiedUrl) continue;

    // Hard Mandatory Location Gate (Coimbatore, Chennai, Bengaluru ONLY)
    const locText = (job.location || '').trim();
    const targetCity = classifyTargetCity(locText);
    if (!isAllowedLocation(locText) || !targetCity) {
      preDisqualified.push({
        ...job,
        url_verification_status: 'LOCATION_MISMATCH',
        rejectReason: `LOCATION_MISMATCH: "${locText || 'Unspecified'}" is outside Coimbatore, Chennai, or Bengaluru.`,
        checkedAt: new Date().toISOString()
      });
      continue;
    }

    // Strict 30-Day Freshness Gate
    const freshness = calculatePostingFreshness(job.posting_date || job.postedDate || 'Recent', referenceDate);
    if (!freshness.is_within_30_days) {
      console.warn(`[CONNECTOR FILTER] Excluded older job (>30 days): "${job.title}" (${freshness.freshness_label})`);
      continue;
    }

    // Re-run scoreJob (enforces evaluateRoleFit, S_core > 0, and score >= 75%)
    const scored = scoreJob({
      title: job.title,
      company: job.company,
      location: locText,
      description: job.description,
      skills: job.skills,
      experience: job.experience
    });

    if (!scored.eligible || scored.matchScore < MIN_MATCH_SCORE) {
      preDisqualified.push({
        ...job,
        url_verification_status: 'IRRELEVANT_STACK',
        rejectReason: scored.rejectReason || `IRRELEVANT_STACK: Below ${MIN_MATCH_SCORE}% threshold or S_core = 0.`,
        checkedAt: new Date().toISOString()
      });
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
      location: locText,
      targetCity,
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

  // Step 5: Sort strictly by relevance (matchScore desc, then fresher age asc)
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

  const citySummary = summarizeCities(top20);
  const totalRejected = [...verification.rejectedJobs, ...preDisqualified];

  console.log(`[CONNECTOR HUB] Ranked Top ${top20.length} real 3-city vacancies | Distribution -> Coimbatore: ${citySummary.Coimbatore}, Chennai: ${citySummary.Chennai}, Bengaluru: ${citySummary.Bengaluru}`);

  return {
    allEligible: candidateJobs,
    top20Jobs: top20,
    rejectedJobs: totalRejected,
    citySummary
  };
}

module.exports = {
  discoverAndRankJobs
};
