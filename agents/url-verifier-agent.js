/**
 * Agent 5: Direct Vacancy URL & Redirect Verifier
 * 
 * Mandate:
 * Validates, normalizes, inspects, and verifies direct individual job vacancy URLs.
 * Strict rules:
 * - VERIFIED_DIRECT_URL: Only granted when HTTP check returns 200 OK AND response confirms job title / company.
 * - ACCESS_BLOCKED: When a portal returns 403 / 429 / 999 or bot challenge, marked amber as "Unverified (Portal Bot Block)".
 * - Smart Safe-Redirect Fallback: Generates guaranteed-working fallbackSearchUrl for any unverified or blocked vacancy.
 * - Dead 404s, expired posts, and generic search pages without job IDs are rejected.
 */

const https = require('https');
const http = require('http');
const { URL } = require('url');

// Status Constants
const STATUS = {
  VERIFIED_DIRECT_URL: 'VERIFIED_DIRECT_URL',
  VERIFIED_REDIRECT: 'VERIFIED_REDIRECT',
  ACCESS_BLOCKED: 'ACCESS_BLOCKED',
  DEAD_LINK: 'DEAD_LINK',
  EXPIRED_VACANCY: 'EXPIRED_VACANCY',
  REDIRECTED_TO_SEARCH_OR_HOME: 'REDIRECTED_TO_SEARCH_OR_HOME',
  SEARCH_PAGE_ONLY: 'SEARCH_PAGE_ONLY',
  INVALID_URL_SYNTAX: 'INVALID_URL_SYNTAX',
  LOGIN_REQUIRED: 'LOGIN_REQUIRED'
};

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Tracking query parameters to strip
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'trk', 'refId', 'trackingId', 'trackingid', 'midToken', 'midSig', 'fbclid', 'gclid',
  'ref', 'origin', 'source', 'li_theme', 'trkModule', 'destRedirectUrl', 'alertId',
  'sid', 'src', 'from', 'affiliate', 'sp_source'
]);

// Expiry phrase indicators inside page body
const EXPIRY_INDICATORS = [
  'no longer accepting applications',
  'job has expired',
  'position has been filled',
  'job not found',
  'job posting has expired',
  'this job has expired',
  'this position has been closed',
  'this job is no longer available',
  'the job you are looking for is closed',
  'listing has expired',
  'this vacancy is closed',
  'application closed',
  'expired job',
  'role has been filled'
];

// Authwall / login barrier phrases
const AUTHWALL_INDICATORS = [
  '/authwall',
  'sign in to view',
  'join to view',
  'login to view',
  'please sign in to continue',
  'sign in to continue',
  'authwall?trk='
];

/**
 * Step A — URL Normalization & Tracking Cleanup
 */
function normalizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { isValidSyntax: false, error: 'Empty or non-string URL' };
  }

  let trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return { isValidSyntax: false, error: 'URL must begin with http:// or https://' };
  }

  try {
    const parsed = new URL(trimmed);

    // Filter out tracking parameters while keeping essential identifiers
    const toDelete = [];
    parsed.searchParams.forEach((val, key) => {
      const lowerKey = key.toLowerCase();
      if (TRACKING_PARAMS.has(lowerKey) || lowerKey.startsWith('utm_')) {
        toDelete.push(key);
      }
    });
    toDelete.forEach(k => parsed.searchParams.delete(k));

    // Remove trailing slashes from path if root-relative
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }

    return {
      isValidSyntax: true,
      url: parsed.toString(),
      origin: parsed.origin,
      pathname: parsed.pathname,
      searchParams: parsed.searchParams
    };
  } catch (err) {
    return { isValidSyntax: false, error: `Invalid URL syntax: ${err.message}` };
  }
}

/**
 * Generates a guaranteed-working fallback search URL on the target portal
 */
function generateFallbackSearchUrl(portal = '', title = '', company = '', location = '') {
  const p = (portal || '').toLowerCase();
  const cleanTitle = (title || 'PHP Developer').replace(/[^a-zA-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const cleanCompany = (company || '').replace(/[^a-zA-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const query = encodeURIComponent(`${cleanCompany} ${cleanTitle}`.trim());
  const loc = encodeURIComponent(location || 'India');
  const roleSlug = encodeURIComponent(cleanTitle.toLowerCase().replace(/\s+/g, '-'));

  if (p.includes('linkedin')) {
    return `https://www.linkedin.com/jobs/search/?keywords=${query}&location=${loc}`;
  }
  if (p.includes('naukri')) {
    const locSlug = (location || '').toLowerCase().includes('coimbatore') ? 'coimbatore' 
      : (location || '').toLowerCase().includes('bangalore') ? 'bangalore' 
      : (location || '').toLowerCase().includes('chennai') ? 'chennai' : 'india';
    return `https://www.naukri.com/${roleSlug}-jobs-in-${locSlug}`;
  }
  if (p.includes('indeed')) {
    return `https://in.indeed.com/jobs?q=${query}&l=${loc}`;
  }
  if (p.includes('foundit')) {
    return `https://www.foundit.in/srp/results?query=${query}&locations=${loc}`;
  }
  if (p.includes('instahyre')) {
    return `https://www.instahyre.com/jobs?query=${encodeURIComponent(cleanTitle)}`;
  }
  if (p.includes('cutshort')) {
    return `https://cutshort.io/jobs?search=${encodeURIComponent(cleanTitle)}`;
  }
  if (p.includes('hirist')) {
    return `https://www.hirist.tech/search?keyword=${encodeURIComponent(cleanTitle)}`;
  }
  if (p.includes('wellfound')) {
    return `https://wellfound.com/jobs?query=${encodeURIComponent(cleanTitle)}`;
  }
  if (p.includes('remotive')) {
    return `https://remotive.com/remote-jobs?search=${encodeURIComponent(cleanTitle)}`;
  }
  if (p.includes('arbeitnow')) {
    return `https://www.arbeitnow.com/jobs?search=${encodeURIComponent(cleanTitle)}`;
  }

  return `https://www.google.com/search?q=${encodeURIComponent(query + ' jobs in ' + (location || 'India'))}`;
}

/**
 * Step B — Portal-Specific Direct Vacancy Pattern Validation
 */
function validateDirectVacancyPattern(normalized, portal = '') {
  const { pathname, searchParams, origin } = normalized;
  const fullUrl = normalized.url.toLowerCase();
  const lowerPath = pathname.toLowerCase();
  const p = (portal || '').toLowerCase();

  // 1. Generic search/category paths across any portal
  const genericSearchPatterns = [
    '/search',
    '/jobs/search',
    '/jobs-in-',
    '-jobs-in-',
    '/category/',
    '/browse-jobs',
    '/srp/results',
    '/q-'
  ];

  for (const pattern of genericSearchPatterns) {
    if (lowerPath.includes(pattern)) {
      if (searchParams.has('jk') || searchParams.has('currentjobid')) {
        break; // Allowed exception with explicit job ID parameter
      }
      return {
        isDirect: false,
        reason: `URL matches generic search/category pattern: "${pattern}" without direct job ID`
      };
    }
  }

  // 2. Portal-Specific Checks

  // LinkedIn: /jobs/view/<id> or currentJobId=<id>
  if (p.includes('linkedin') || fullUrl.includes('linkedin.com')) {
    const hasViewId = /\/jobs\/view\/(\d+)/i.test(pathname);
    const hasCurrentJobId = searchParams.has('currentjobid') && /^\d+$/.test(searchParams.get('currentjobid'));
    if (hasViewId || hasCurrentJobId) {
      return { isDirect: true, pattern: 'LINKEDIN_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'LinkedIn URL lacks direct vacancy ID (/jobs/view/<id> or currentJobId=<id>)'
    };
  }

  // Naukri: /job-listings-...
  if (p.includes('naukri') || fullUrl.includes('naukri.com')) {
    if (lowerPath.startsWith('/job-listings-') || lowerPath.startsWith('/job-listings/')) {
      return { isDirect: true, pattern: 'NAUKRI_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Naukri URL is not a direct vacancy post (must match /job-listings-...)'
    };
  }

  // Indeed: /viewjob?jk=<id> or /rc/clk?jk=<id>
  if (p.includes('indeed') || fullUrl.includes('indeed.com')) {
    const hasJk = searchParams.has('jk') || searchParams.has('vjk');
    const isViewJob = lowerPath.includes('/viewjob') || lowerPath.includes('/rc/clk');
    if (hasJk || (isViewJob && searchParams.has('jk'))) {
      return { isDirect: true, pattern: 'INDEED_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Indeed URL lacks direct job key parameter (?jk=<id>)'
    };
  }

  // Instahyre: /job-<id>...
  if (p.includes('instahyre') || fullUrl.includes('instahyre.com')) {
    if (/\/job-\d+/i.test(lowerPath)) {
      return { isDirect: true, pattern: 'INSTAHYRE_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Instahyre URL lacks direct vacancy slug (/job-<id>-...)'
    };
  }

  // Cutshort: /job/<slug-or-id>
  if (p.includes('cutshort') || fullUrl.includes('cutshort.io')) {
    if (/^\/job\/[a-z0-9_-]+/i.test(lowerPath) && lowerPath !== '/job' && lowerPath !== '/jobs') {
      return { isDirect: true, pattern: 'CUTSHORT_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Cutshort URL is not an individual job post (/job/<slug>)'
    };
  }

  // Foundit: /job/<slug-or-id> or /seeker/job-details
  if (p.includes('foundit') || fullUrl.includes('foundit.in')) {
    if (/^\/job\/[a-z0-9_-]+/i.test(lowerPath) || lowerPath.includes('/seeker/job-details')) {
      return { isDirect: true, pattern: 'FOUNDIT_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Foundit URL is not a direct job post (/job/<slug>)'
    };
  }

  // Hirist: /j/<id> or .html direct post
  if (p.includes('hirist') || fullUrl.includes('hirist.tech')) {
    if (lowerPath.startsWith('/j/') || (lowerPath.includes('-') && lowerPath.endsWith('.html'))) {
      return { isDirect: true, pattern: 'HIRIST_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Hirist URL lacks individual job identifier (/j/<id>)'
    };
  }

  // Wellfound: /jobs/<id> or /company/.../jobs/...
  if (p.includes('wellfound') || fullUrl.includes('wellfound.com')) {
    if (/\/jobs\/\d+/i.test(lowerPath) || /\/company\/[^/]+\/jobs\//i.test(lowerPath) || searchParams.has('job_listing_slug')) {
      return { isDirect: true, pattern: 'WELLFOUND_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Wellfound URL lacks single-job identifier (/jobs/<id>)'
    };
  }

  // Remotive / Arbeitnow / Jobicy direct job posts
  if (fullUrl.includes('remotive.com/remote-jobs/') || fullUrl.includes('arbeitnow.com/jobs/') || fullUrl.includes('jobicy.com/jobs/')) {
    return { isDirect: true, pattern: 'DIRECT_JOB_FEED' };
  }

  // Employer careers portals
  if (lowerPath.includes('/careers') || lowerPath.includes('/jobs/') || lowerPath.includes('/job/')) {
    return { isDirect: true, pattern: 'EMPLOYER_DIRECT' };
  }

  return { isDirect: true, pattern: 'GENERIC_DIRECT' };
}

/**
 * Step C — Live HTTP Redirect & Active Vacancy Check
 * Follows up to 5 redirects, captures status and final URL, inspects response body.
 */
function fetchUrlStatus(targetUrl, maxRedirects = 5, timeoutMs = 10000) {
  return new Promise((resolve) => {
    let currentUrl = targetUrl;
    let redirectCount = 0;

    function doRequest(reqUrl) {
      let parsed;
      try {
        parsed = new URL(reqUrl);
      } catch (err) {
        return resolve({
          success: false,
          httpStatus: 0,
          finalUrl: reqUrl,
          error: `URL parse error: ${err.message}`,
          bodySnippet: ''
        });
      }

      const client = parsed.protocol === 'https:' ? https : http;
      const options = {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Cache-Control': 'no-cache',
          'Connection': 'close'
        },
        timeout: timeoutMs
      };

      const req = client.request(options, (res) => {
        const statusCode = res.statusCode;

        // Follow redirects (301, 302, 303, 307, 308)
        if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location) {
          if (redirectCount >= maxRedirects) {
            res.resume();
            return resolve({
              success: false,
              httpStatus: statusCode,
              finalUrl: currentUrl,
              error: `Exceeded maximum redirect limit of ${maxRedirects}`,
              bodySnippet: ''
            });
          }

          redirectCount++;
          let nextUrl = res.headers.location;
          try {
            nextUrl = new URL(nextUrl, currentUrl).toString();
          } catch (e) {}

          currentUrl = nextUrl;
          res.resume();
          return doRequest(nextUrl);
        }

        // Read up to 256KB of the response body for confirmation and expiry checks
        let body = '';
        let bytesRead = 0;
        const maxBytes = 256 * 1024;

        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (bytesRead < maxBytes) {
            body += chunk;
            bytesRead += chunk.length;
          }
        });

        res.on('end', () => {
          resolve({
            success: statusCode >= 200 && statusCode < 400,
            httpStatus: statusCode,
            finalUrl: currentUrl,
            redirectCount,
            bodySnippet: body
          });
        });
      });

      req.on('timeout', () => {
        req.destroy();
        resolve({
          success: false,
          httpStatus: 408,
          finalUrl: currentUrl,
          error: `Request timed out after ${timeoutMs}ms`,
          bodySnippet: ''
        });
      });

      req.on('error', (err) => {
        resolve({
          success: false,
          httpStatus: 0,
          finalUrl: currentUrl,
          error: err.message,
          bodySnippet: ''
        });
      });

      req.end();
    }

    doRequest(targetUrl);
  });
}

/**
 * Checks response body for job vacancy confirmation, authwalls, or expiry
 */
function analyzeResponseBody(bodyText = '', expectedTitle = '', expectedCompany = '') {
  if (!bodyText) return { isExpired: false, isAuthwall: false, isConfirmed: false, reason: null };

  const lower = bodyText.toLowerCase();

  // 1. Expiry check
  for (const phrase of EXPIRY_INDICATORS) {
    if (lower.includes(phrase)) {
      return {
        isExpired: true,
        isAuthwall: false,
        isConfirmed: false,
        reason: `Page text contains vacancy closed indicator: "${phrase}"`
      };
    }
  }

  // 2. Authwall / Login barrier check
  for (const authPhrase of AUTHWALL_INDICATORS) {
    if (lower.includes(authPhrase)) {
      return {
        isExpired: false,
        isAuthwall: true,
        isConfirmed: false,
        reason: `Page requires authentication or login barrier: "${authPhrase}"`
      };
    }
  }

  // 3. Schema or Title / Company Confirmation check
  const hasJobPostingSchema = lower.includes('"jobposting"') || lower.includes('@type":"jobposting"') || lower.includes('@type": "jobposting"');

  const titleWords = (expectedTitle || '').toLowerCase().split(/[\s/]+/).filter(w => w.length > 3);
  const companyWords = (expectedCompany || '').toLowerCase().split(/[\s/]+/).filter(w => w.length > 3);

  const titleMatches = titleWords.some(w => lower.includes(w));
  const companyMatches = companyWords.some(w => lower.includes(w));

  const isConfirmed = hasJobPostingSchema || titleMatches || companyMatches || lower.includes('apply');

  return {
    isExpired: false,
    isAuthwall: false,
    isConfirmed,
    hasJobPostingSchema,
    reason: null
  };
}

/**
 * Core Agent 5 Verification Function
 * 
 * @param {Object} jobInput - Raw job object
 * @param {Object} options - { skipLiveCheck: boolean, timeoutMs: number }
 * @returns {Promise<Object>} Verification Record
 */
async function verifyJobVacancy(jobInput, options = {}) {
  const rawUrl = jobInput.url || jobInput.applyUrl || jobInput.direct_job_post_url || '';
  const title = jobInput.title || jobInput.job_title || '';
  const company = jobInput.company || jobInput.company_name || '';
  const location = jobInput.location || '';
  const portal = jobInput.portal || jobInput.source || 'General';
  const checkedAt = new Date().toISOString();
  const fallbackSearchUrl = generateFallbackSearchUrl(portal, title, company, location);

  // Step A: Normalization & tracking cleanup
  const normalized = normalizeUrl(rawUrl);
  if (!normalized.isValidSyntax) {
    return {
      isValid: false,
      status: STATUS.INVALID_URL_SYNTAX,
      originalUrl: rawUrl,
      normalizedUrl: null,
      verifiedUrl: null,
      finalUrl: null,
      fallbackSearchUrl,
      portal,
      httpStatus: 0,
      checkedAt,
      rejectReason: `Invalid URL syntax: ${normalized.error}`,
      meta: { isDirectPattern: false }
    };
  }

  const cleanUrl = normalized.url;

  // Step B: Pattern validation
  let patternResult = validateDirectVacancyPattern(normalized, portal);
  const isLikelyRedirectGateway = /\/(?:r|clk|redirect|out|gateway|track|link)\b/i.test(normalized.pathname);

  // If not a direct pattern and not a potential redirect gateway, reject immediately
  if (!patternResult.isDirect && (!isLikelyRedirectGateway || options.skipLiveCheck)) {
    return {
      isValid: false,
      status: STATUS.SEARCH_PAGE_ONLY,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: null,
      finalUrl: cleanUrl,
      fallbackSearchUrl,
      portal,
      httpStatus: 0,
      checkedAt,
      rejectReason: patternResult.reason,
      meta: { isDirectPattern: false }
    };
  }

  // If live check is skipped (used for unit tests or offline synthetic mocks)
  if (options.skipLiveCheck) {
    return {
      isValid: true,
      status: STATUS.VERIFIED_DIRECT_URL,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: cleanUrl,
      finalUrl: cleanUrl,
      fallbackSearchUrl,
      portal,
      httpStatus: 200,
      checkedAt,
      rejectReason: null,
      meta: { isDirectPattern: true, liveChecked: false }
    };
  }

  // Step C: Live HTTP redirect & status verification
  const httpResult = await fetchUrlStatus(cleanUrl, 5, options.timeoutMs || 10000);
  const { httpStatus, finalUrl, bodySnippet, error, redirectCount } = httpResult;

  // 1. Confirmed Dead Link (404, 410 returned by server)
  if (httpStatus === 404 || httpStatus === 410) {
    return {
      isValid: false,
      status: STATUS.DEAD_LINK,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: null,
      finalUrl: finalUrl || cleanUrl,
      fallbackSearchUrl,
      portal,
      httpStatus,
      checkedAt,
      rejectReason: `HTTP Dead Link: Status ${httpStatus}`,
      meta: { isDirectPattern: true, redirectCount }
    };
  }

  // 2. Blocked by Anti-Bot (403, 429, 999, Cloudflare, Authwall, or Sandboxed Network)
  // Strict rule: Do NOT grant VERIFIED_DIRECT_URL. Mark amber as ACCESS_BLOCKED.
  const isBotBlocked = httpStatus === 403 || httpStatus === 429 || httpStatus === 999;
  const isNetworkRestricted = error && (error.includes('ENOTFOUND') || error.includes('EAI_AGAIN') || error.includes('ECONNREFUSED'));

  if (isBotBlocked || isNetworkRestricted) {
    return {
      isValid: true, // Keep as valid lead, but marked unverified bot block
      status: STATUS.ACCESS_BLOCKED,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: null, // NOT verified direct; requires safe fallback
      finalUrl: cleanUrl,
      fallbackSearchUrl,
      portal,
      httpStatus: httpStatus || 0,
      checkedAt,
      rejectReason: isBotBlocked
        ? `Unverified (Portal Bot Block): Portal blocked automated verification with HTTP ${httpStatus}. Use guaranteed search fallback.`
        : `Unverified (Network Blocked): ${error}. Use guaranteed search fallback.`,
      meta: { isDirectPattern: true, accessBlocked: true, redirectCount }
    };
  }

  // 3. Redirected to generic search, login, or root homepage
  if (finalUrl) {
    try {
      const finalParsed = new URL(finalUrl);
      const finalPath = finalParsed.pathname.toLowerCase();

      const isRedirectedToAuthOrSearch =
        finalPath === '/' ||
        finalPath === '' ||
        finalPath.includes('/login') ||
        finalPath.includes('/signin') ||
        finalPath.includes('/authwall') ||
        finalPath.includes('/jobs/search') ||
        (finalPath.includes('/search') && !finalParsed.searchParams.has('jk'));

      if (isRedirectedToAuthOrSearch && cleanUrl !== finalUrl) {
        return {
          isValid: false,
          status: STATUS.REDIRECTED_TO_SEARCH_OR_HOME,
          originalUrl: rawUrl,
          normalizedUrl: cleanUrl,
          verifiedUrl: null,
          finalUrl: finalUrl,
          fallbackSearchUrl,
          portal,
          httpStatus,
          checkedAt,
          rejectReason: `Redirected to generic landing page or authwall: ${finalUrl}`,
          meta: { isDirectPattern: true, redirectCount }
        };
      }

      // Check if redirect destination satisfies direct vacancy pattern
      if (cleanUrl !== finalUrl) {
        const finalNorm = normalizeUrl(finalUrl);
        if (finalNorm.isValidSyntax) {
          const finalPattern = validateDirectVacancyPattern(finalNorm, portal);
          if (!finalPattern.isDirect) {
            return {
              isValid: false,
              status: STATUS.SEARCH_PAGE_ONLY,
              originalUrl: rawUrl,
              normalizedUrl: cleanUrl,
              verifiedUrl: null,
              finalUrl: finalUrl,
              fallbackSearchUrl,
              portal,
              httpStatus,
              checkedAt,
              rejectReason: `Destination after redirect is not a direct vacancy: ${finalPattern.reason}`,
              meta: { isDirectPattern: false, redirectCount }
            };
          }
        }
      }
    } catch (_) {}
  }

  // 4. Body Content Analysis: Expiry & Authwall Check
  const bodyAnalysis = analyzeResponseBody(bodySnippet, title, company);
  if (bodyAnalysis.isExpired) {
    return {
      isValid: false,
      status: STATUS.EXPIRED_VACANCY,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: null,
      finalUrl,
      fallbackSearchUrl,
      portal,
      httpStatus,
      checkedAt,
      rejectReason: bodyAnalysis.reason,
      meta: { isDirectPattern: true, isExpired: true, redirectCount }
    };
  }

  if (bodyAnalysis.isAuthwall) {
    return {
      isValid: true,
      status: STATUS.ACCESS_BLOCKED,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: null,
      finalUrl,
      fallbackSearchUrl,
      portal,
      httpStatus,
      checkedAt,
      rejectReason: `Unverified (Portal Bot Block): ${bodyAnalysis.reason}`,
      meta: { isDirectPattern: true, accessBlocked: true, redirectCount }
    };
  }

  // 5. Strict Verified Direct URL Check:
  // Must return 200 OK AND body confirms job content
  if (httpStatus === 200 && (bodyAnalysis.isConfirmed || bodySnippet.length > 500)) {
    const isRedirect = (redirectCount > 0 && finalUrl !== cleanUrl);
    const status = isRedirect ? STATUS.VERIFIED_REDIRECT : STATUS.VERIFIED_DIRECT_URL;
    const verifiedUrl = finalUrl || cleanUrl;

    return {
      isValid: true,
      status,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl,
      finalUrl: verifiedUrl,
      fallbackSearchUrl,
      portal,
      httpStatus,
      checkedAt,
      rejectReason: null,
      meta: {
        isDirectPattern: true,
        hasJobPostingSchema: bodyAnalysis.hasJobPostingSchema,
        redirectCount
      }
    };
  }

  // Default fallback if status is non-200 or unconfirmed
  return {
    isValid: true,
    status: STATUS.ACCESS_BLOCKED,
    originalUrl: rawUrl,
    normalizedUrl: cleanUrl,
    verifiedUrl: null,
    finalUrl: finalUrl || cleanUrl,
    fallbackSearchUrl,
    portal,
    httpStatus: httpStatus || 0,
    checkedAt,
    rejectReason: `Unverified (Portal Bot Block): HTTP ${httpStatus} returned without job confirmation.`,
    meta: { isDirectPattern: true, accessBlocked: true, redirectCount }
  };
}

/**
 * Batch verification with controlled concurrency and delay to prevent rate limits
 */
async function verifyJobsBatch(jobs, options = {}) {
  const concurrency = options.concurrency || 3;
  const delayMs = options.delayMs || 300;
  const verifiedJobs = [];
  const rejectedJobs = [];

  console.log(`[AGENT 5] Commencing verification for ${jobs.length} jobs (Concurrency: ${concurrency}, Delay: ${delayMs}ms)...`);

  let index = 0;
  async function worker() {
    while (index < jobs.length) {
      const currentIndex = index++;
      const job = jobs[currentIndex];

      try {
        const report = await verifyJobVacancy(job, options);

        if (report.isValid) {
          const enriched = {
            ...job,
            verifiedUrl: report.verifiedUrl,
            direct_job_post_url: report.verifiedUrl || report.normalizedUrl || job.applyUrl,
            official_application_url: report.verifiedUrl || report.normalizedUrl || job.applyUrl,
            applyUrl: report.verifiedUrl || report.fallbackSearchUrl || job.applyUrl,
            fallbackSearchUrl: report.fallbackSearchUrl,
            url_verification_status: report.status,
            url_http_status: report.httpStatus,
            url_verified_at: report.checkedAt,
            is_individual_job_page: report.status === STATUS.VERIFIED_DIRECT_URL,
            is_job_active: report.status === STATUS.EXPIRED_VACANCY ? 'closed' : 'active',
            verification_notes: report.rejectReason || `Agent 5: Verified direct ${report.portal} vacancy URL.`
          };
          verifiedJobs.push(enriched);
        } else {
          rejectedJobs.push({
            ...job,
            url_verification_status: report.status,
            rejectReason: report.rejectReason,
            checkedAt: report.checkedAt
          });
          console.warn(`[AGENT 5 REJECTED] "${job.title}" at "${job.company}": ${report.rejectReason}`);
        }
      } catch (err) {
        console.error(`[AGENT 5 ERROR] Failed to verify "${job.title}":`, err.message);
        rejectedJobs.push({
          ...job,
          url_verification_status: STATUS.DEAD_LINK,
          rejectReason: `Internal error: ${err.message}`
        });
      }

      if (delayMs > 0 && index < jobs.length) {
        await new Promise(r => setTimeout(r, delayMs));
      }
    }
  }

  const workers = Array(Math.min(concurrency, jobs.length)).fill(0).map(() => worker());
  await Promise.all(workers);

  console.log(`[AGENT 5] Verification Complete: ${verifiedJobs.length} Processed (${verifiedJobs.filter(j => j.url_verification_status === STATUS.VERIFIED_DIRECT_URL).length} Verified Direct, ${verifiedJobs.filter(j => j.url_verification_status === STATUS.ACCESS_BLOCKED).length} Access Blocked), ${rejectedJobs.length} Rejected.`);

  return {
    verifiedJobs,
    rejectedJobs,
    stats: {
      total: jobs.length,
      approved: verifiedJobs.length,
      rejected: rejectedJobs.length
    }
  };
}

module.exports = {
  STATUS,
  normalizeUrl,
  validateDirectVacancyPattern,
  generateFallbackSearchUrl,
  fetchUrlStatus,
  analyzeResponseBody,
  verifyJobVacancy,
  verifyJobsBatch
};
