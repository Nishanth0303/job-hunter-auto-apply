/**
 * Agent 5 Bridge / Proxy Module
 * Re-exports the production implementation in agents/url-verifier-agent.js
 * while preserving legacy synchronous compatibility for existing consumers.
 */

const verifier = require('./agents/url-verifier-agent');

function analyzeUrlStructure(url, portal) {
  const norm = verifier.normalizeUrl(url);
  if (!norm.isValidSyntax) {
    return { isSearch: true, isIndividual: false, reason: norm.error };
  }
  const pattern = verifier.validateDirectVacancyPattern(norm, portal);
  return {
    isSearch: !pattern.isDirect,
    isIndividual: pattern.isDirect,
    reason: pattern.reason || 'Direct vacancy pattern confirmed'
  };
}

function verifyJobVacancySync(input) {
  const rawUrl = input.applyUrl || input.direct_job_post_url || input.url || '';
  const portal = input.portal || input.source || 'General';
  const norm = verifier.normalizeUrl(rawUrl);

  if (!norm.isValidSyntax) {
    return {
      job_title: input.title || input.job_title || '',
      company_name: input.company || input.company_name || '',
      location: input.location || '',
      portal,
      job_id: input.id || input.job_id || '',
      direct_job_post_url: '',
      official_application_url: '',
      url_verification_status: verifier.STATUS.INVALID_URL_SYNTAX,
      is_individual_job_page: false,
      is_job_active: 'inactive',
      verification_notes: norm.error,
      verified_at: new Date().toISOString()
    };
  }

  const pattern = verifier.validateDirectVacancyPattern(norm, portal);
  const cleanUrl = norm.url;
  const isIndividual = pattern.isDirect;
  const status = isIndividual ? verifier.STATUS.VERIFIED_DIRECT_URL : verifier.STATUS.SEARCH_PAGE_ONLY;

  return {
    job_title: input.title || input.job_title || '',
    company_name: input.company || input.company_name || '',
    location: input.location || '',
    portal,
    job_id: input.id || input.job_id || '',
    original_search_url: input.original_search_url || '',
    direct_job_post_url: isIndividual ? cleanUrl : '',
    official_application_url: isIndividual ? cleanUrl : '',
    verifiedUrl: isIndividual ? cleanUrl : '',
    fallbackSearchUrl: verifier.generateFallbackSearchUrl(portal, input.title || input.job_title || '', input.company || input.company_name || ''),
    url_verification_status: status,
    is_individual_job_page: isIndividual,
    is_job_active: isIndividual ? 'active' : 'unknown',
    verification_notes: isIndividual ? `Agent 5: Verified direct ${portal} vacancy URL.` : pattern.reason,
    verified_at: new Date().toISOString()
  };
}

function processAndFilterJobs(jobsList) {
  const verifiedJobs = [];
  const rejectedVacancies = [];

  for (const rawJob of jobsList) {
    const report = verifyJobVacancySync(rawJob);
    const enhancedJob = {
      ...rawJob,
      verifiedUrl: report.direct_job_post_url,
      direct_job_post_url: report.direct_job_post_url,
      official_application_url: report.official_application_url,
      applyUrl: report.direct_job_post_url || rawJob.applyUrl,
      fallbackSearchUrl: report.fallbackSearchUrl,
      url_verification_status: report.url_verification_status,
      is_individual_job_page: report.is_individual_job_page,
      is_job_active: report.is_job_active,
      verification_notes: report.verification_notes,
      verified_at: report.verified_at
    };

    if (
      report.url_verification_status === verifier.STATUS.VERIFIED_DIRECT_URL ||
      report.url_verification_status === verifier.STATUS.VERIFIED_REDIRECT
    ) {
      verifiedJobs.push(enhancedJob);
    } else {
      rejectedVacancies.push(report);
    }
  }

  return {
    verifiedJobs,
    rejectedVacancies,
    totalReceived: jobsList.length,
    totalVerified: verifiedJobs.length,
    totalRejected: rejectedVacancies.length
  };
}

module.exports = {
  STATUS: verifier.STATUS,
  verifyJobVacancy: verifyJobVacancySync,
  verifyJobVacancyAsync: verifier.verifyJobVacancy,
  verifyJobsBatch: verifier.verifyJobsBatch,
  processAndFilterJobs,
  analyzeUrlStructure,
  normalizeUrl: verifier.normalizeUrl,
  validateDirectVacancyPattern: verifier.validateDirectVacancyPattern,
  generateFallbackSearchUrl: verifier.generateFallbackSearchUrl
};
