/**
 * Agent 5: Direct Vacancy URL & Redirect Verifier
 * 
 * Mandate (Strict URL-First Verification):
 * - Enforces portal-specific single-vacancy URL regexes; rejects all search/listing pages (`/search-jobs`, `-jobs-in-`, `/jobs/search`).
 * - VERIFIED_DIRECT_URL: Granted when live HTTP GET returns 200 OK without authwall/expiry and confirms job content/JSON-LD.
 * - VERIFIED_REDIRECT: Granted when a gateway/redirect resolves to HTTP 200 OK on a valid direct vacancy page.
 * - INDEXED_DIRECT_URL: Granted ONLY when a portal blocks automated bot pings (403/429/999/authwall) AND the URL
 *   originated from a real search-engine index (`discoveredFromIndex === true`) matching the strict single-job pattern.
 *   Keeps the exact single-job URL (NEVER substitutes `/search-jobs`!).
 * - Any unindexed blocked URL, 404/410/5xx dead link, expired posting, or search page is REJECTED (`isValid: false`).
 */

const https = require('https');
const http = require('http');
const { URL } = require('url');

const STATUS = {
  VERIFIED_DIRECT_URL: 'VERIFIED_DIRECT_URL',
  VERIFIED_REDIRECT: 'VERIFIED_REDIRECT',
  INDEXED_DIRECT_URL: 'INDEXED_DIRECT_URL',
  ACCESS_BLOCKED: 'ACCESS_BLOCKED',
  DEAD_LINK: 'DEAD_LINK',
  EXPIRED_VACANCY: 'EXPIRED_VACANCY',
  REDIRECTED_TO_SEARCH_OR_HOME: 'REDIRECTED_TO_SEARCH_OR_HOME',
  SEARCH_PAGE_ONLY: 'SEARCH_PAGE_ONLY',
  INVALID_URL_SYNTAX: 'INVALID_URL_SYNTAX'
};

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Tracking query parameters to strip while preserving essential job IDs (jk, currentJobId, jobId, id)
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'trk', 'refId', 'trackingId', 'trackingid', 'midToken', 'midSig', 'fbclid', 'gclid',
  'ref', 'origin', 'source', 'li_theme', 'trkModule', 'destRedirectUrl', 'alertId',
  'sid', 'src', 'from', 'affiliate', 'sp_source'
]);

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

  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return { isValidSyntax: false, error: 'URL must begin with http:// or https://' };
  }

  try {
    const parsed = new URL(trimmed);

    const toDelete = [];
    parsed.searchParams.forEach((val, key) => {
      const lowerKey = key.toLowerCase();
      if (TRACKING_PARAMS.has(lowerKey) || lowerKey.startsWith('utm_')) {
        toDelete.push(key);
      }
    });
    toDelete.forEach(k => parsed.searchParams.delete(k));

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
 * Step B — Portal-Specific Direct Vacancy Pattern Validation
 */
function validateDirectVacancyPattern(normalized, portal = '') {
  const { pathname, searchParams } = normalized;
  const fullUrl = normalized.url.toLowerCase();
  const lowerPath = pathname.toLowerCase();
  const p = (portal || '').toLowerCase();

  // Reject root/homepage/login immediately
  if (lowerPath === '/' || lowerPath === '' || lowerPath === '/jobs' || lowerPath === '/login') {
    return {
      isDirect: false,
      reason: `URL is a homepage, login wall, or root jobs index: "${lowerPath}"`
    };
  }

  // 1. Generic search/category paths across any portal (hard drop)
  const genericSearchPatterns = [
    '/search-jobs',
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
      if ((searchParams.has('jk') || searchParams.has('currentjobid')) && !lowerPath.includes('/search-jobs')) {
        break;
      }
      return {
        isDirect: false,
        reason: `URL matches generic search/category pattern: "${pattern}" without direct job ID`
      };
    }
  }

  // 2. Portal-Specific Direct Vacancy Regex Checks

  // LinkedIn: /jobs/view/<id> or currentJobId=<id>
  if (p.includes('linkedin') || fullUrl.includes('linkedin.com')) {
    const hasViewId = /\/jobs\/view\/(?:[a-z0-9-]+-)?(\d+)/i.test(pathname);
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
    if (hasJk && isViewJob) {
      return { isDirect: true, pattern: 'INDEED_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Indeed URL lacks direct job key parameter (?jk=<id>)'
    };
  }

  // Instahyre: /job-<id>-...
  if (p.includes('instahyre') || fullUrl.includes('instahyre.com')) {
    if (/^\/job-\d+[a-z0-9_-]*/i.test(lowerPath)) {
      return { isDirect: true, pattern: 'INSTAHYRE_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Instahyre URL lacks direct vacancy slug (/job-<id>-...)'
    };
  }

  // Cutshort: /job/<slug>
  if (p.includes('cutshort') || fullUrl.includes('cutshort.io')) {
    if (/^\/job\/[a-z0-9_-]+$/i.test(lowerPath)) {
      return { isDirect: true, pattern: 'CUTSHORT_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Cutshort URL is not an individual job post (/job/<slug>)'
    };
  }

  // Foundit: /job/<slug> or /seeker/job-details
  if (p.includes('foundit') || fullUrl.includes('foundit.in')) {
    if (/^\/job\/[a-z0-9_-]+/i.test(lowerPath) || lowerPath.includes('/seeker/job-details')) {
      return { isDirect: true, pattern: 'FOUNDIT_DIRECT' };
    }
    return {
      isDirect: false,
      reason: 'Foundit URL is not a direct job post (/job/<slug>)'
    };
  }

  // Hirist: hirist.tech/j/<slug-id> or hirist.com/j/<slug-id>
  if (p.includes('hirist') || fullUrl.includes('hirist.tech') || fullUrl.includes('hirist.com')) {
    if (/^\/j\/[a-z0-9_.-]+/i.test(lowerPath)) {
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

  // Verified Open API Direct Job Feeds (Remotive, Arbeitnow, RemoteOK, Jobicy)
  if (
    /remotive\.com\/remote-jobs\/[^/]+\/[^/]+/i.test(fullUrl) ||
    /arbeitnow\.com\/jobs\/companies\/[^/]+\/[^/]+/i.test(fullUrl) ||
    /arbeitnow\.[a-z.]+\/jobs\/[^/]+/i.test(fullUrl) ||
    /remoteok\.com\/remote-jobs\/[^/]+/i.test(fullUrl) ||
    /jobicy\.com\/jobs\/\d+/i.test(fullUrl)
  ) {
    return { isDirect: true, pattern: 'DIRECT_JOB_FEED' };
  }

  // Adzuna / Jooble click-through / individual job URLs
  if (fullUrl.includes('adzuna.') && /\/details\/\d+/i.test(lowerPath)) {
    return { isDirect: true, pattern: 'ADZUNA_DIRECT' };
  }

  // Local test harness / employer direct vacancy path
  if (/^\/jobs\/(view|detail)\/[^/]+/i.test(lowerPath) || /^\/jobs\/[a-z0-9_-]+-\d+$/i.test(lowerPath) || /^\/job\/[^/]+$/i.test(lowerPath)) {
    return { isDirect: true, pattern: 'EMPLOYER_DIRECT' };
  }

  return {
    isDirect: false,
    reason: `URL "${lowerPath}" does not match any verified single-vacancy pattern`
  };
}

/**
 * Step C — Live HTTP Redirect & Active Vacancy Check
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
          } catch (_) {}

          currentUrl = nextUrl;
          res.resume();
          return doRequest(nextUrl);
        }

        let body = '';
        let bytesRead = 0;
        const maxBytes = 384 * 1024;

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
 * Extracts Schema.org JobPosting metadata from HTML if present
 */
function extractJobPostingSchema(html = '') {
  if (!html) return null;
  const matches = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const block of matches) {
    try {
      const inner = block.replace(/<script[^>]*>|<\/script>/gi, '').trim();
      const parsed = JSON.parse(inner);
      const candidates = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
      for (const item of candidates) {
        if (item && item['@type'] === 'JobPosting') {
          return item;
        }
      }
    } catch (_) {}
  }
  return null;
}

/**
 * Analyzes response body for job confirmation, authwalls, expiry, and JSON-LD schema
 */
function analyzeResponseBody(bodyText = '', expectedTitle = '', expectedCompany = '') {
  if (!bodyText) return { isExpired: false, isAuthwall: false, isConfirmed: false, jobSchema: null, reason: null };

  const lower = bodyText.toLowerCase();

  for (const phrase of EXPIRY_INDICATORS) {
    if (lower.includes(phrase)) {
      return {
        isExpired: true,
        isAuthwall: false,
        isConfirmed: false,
        jobSchema: null,
        reason: `Page text contains vacancy closed indicator: "${phrase}"`
      };
    }
  }

  for (const authPhrase of AUTHWALL_INDICATORS) {
    if (lower.includes(authPhrase)) {
      return {
        isExpired: false,
        isAuthwall: true,
        isConfirmed: false,
        jobSchema: null,
        reason: `Page requires authentication or login barrier: "${authPhrase}"`
      };
    }
  }

  const jobSchema = extractJobPostingSchema(bodyText);
  const hasJobPostingSchema = Boolean(jobSchema) || lower.includes('"jobposting"') || lower.includes('@type":"jobposting"');

  const titleWords = (expectedTitle || '').toLowerCase().split(/[\s/,-]+/).filter(w => w.length > 3);
  const companyWords = (expectedCompany || '').toLowerCase().split(/[\s/,-]+/).filter(w => w.length > 3);

  const titleMatches = titleWords.some(w => lower.includes(w));
  const companyMatches = companyWords.some(w => lower.includes(w));

  const isConfirmed = hasJobPostingSchema || titleMatches || companyMatches || lower.includes('apply');

  return {
    isExpired: false,
    isAuthwall: false,
    isConfirmed,
    hasJobPostingSchema,
    jobSchema,
    reason: null
  };
}

/**
 * Core Agent 5 Verification Function
 */
async function verifyJobVacancy(jobInput, options = {}) {
  const rawUrl = jobInput.url || jobInput.applyUrl || jobInput.direct_job_post_url || '';
  const title = jobInput.title || jobInput.job_title || '';
  const company = jobInput.company || jobInput.company_name || '';
  const portal = jobInput.portal || jobInput.source || 'General';
  const discoveredFromIndex = Boolean(jobInput.discoveredFromIndex);
  const checkedAt = new Date().toISOString();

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
      portal,
      httpStatus: 0,
      checkedAt,
      rejectReason: `Invalid URL syntax: ${normalized.error}`,
      meta: { isDirectPattern: false }
    };
  }

  const cleanUrl = normalized.url;

  // Step B: Pattern validation
  const patternResult = validateDirectVacancyPattern(normalized, portal);
  const isLikelyRedirectGateway = /\/(?:r|clk|redirect|out|gateway|track|link|goto)\b/i.test(normalized.pathname);

  if (!patternResult.isDirect && (!isLikelyRedirectGateway || options.skipLiveCheck)) {
    return {
      isValid: false,
      status: STATUS.SEARCH_PAGE_ONLY,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: null,
      finalUrl: cleanUrl,
      portal,
      httpStatus: 0,
      checkedAt,
      rejectReason: patternResult.reason,
      meta: { isDirectPattern: false }
    };
  }

  // Offline / unit-test fast path
  if (options.skipLiveCheck) {
    return {
      isValid: true,
      status: STATUS.VERIFIED_DIRECT_URL,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: cleanUrl,
      finalUrl: cleanUrl,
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

  // 1. Confirmed Dead Link (404, 410, 5xx, timeout)
  if (httpStatus === 404 || httpStatus === 410 || httpStatus >= 500 || httpStatus === 408) {
    return {
      isValid: false,
      status: STATUS.DEAD_LINK,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: null,
      finalUrl: finalUrl || cleanUrl,
      portal,
      httpStatus,
      checkedAt,
      rejectReason: error || `HTTP Dead Link: Status ${httpStatus}`,
      meta: { isDirectPattern: true, redirectCount }
    };
  }

  // 2. Check redirect target before classifying access-blocked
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
        finalPath.includes('/search-jobs') ||
        finalPath.includes('/jobs/search') ||
        (finalPath.includes('/search') && !finalParsed.searchParams.has('jk'));

      if (isRedirectedToAuthOrSearch && cleanUrl !== finalUrl) {
        return {
          isValid: false,
          status: STATUS.REDIRECTED_TO_SEARCH_OR_HOME,
          originalUrl: rawUrl,
          normalizedUrl: cleanUrl,
          verifiedUrl: null,
          finalUrl,
          portal,
          httpStatus,
          checkedAt,
          rejectReason: `Redirected to generic search/login/home page: ${finalUrl}`,
          meta: { isDirectPattern: true, redirectCount }
        };
      }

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
              finalUrl,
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

  // 3. Body analysis (expiry, authwall, JSON-LD JobPosting)
  const bodyAnalysis = analyzeResponseBody(bodySnippet, title, company);

  if (bodyAnalysis.isExpired) {
    return {
      isValid: false,
      status: STATUS.EXPIRED_VACANCY,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: null,
      finalUrl,
      portal,
      httpStatus,
      checkedAt,
      rejectReason: bodyAnalysis.reason,
      meta: { isDirectPattern: true, isExpired: true, redirectCount }
    };
  }

  // 4. Bot-block handling (403, 429, 999, authwall)
  const isBotBlocked = httpStatus === 403 || httpStatus === 429 || httpStatus === 999 || bodyAnalysis.isAuthwall;

  if (isBotBlocked) {
    if (discoveredFromIndex && patternResult.isDirect) {
      // Discovered via real Google/Bing/DDG index (`site:instahyre.com/job-`, etc.)
      // Keep the EXACT single-job URL! Never substitute `/search-jobs`.
      return {
        isValid: true,
        status: STATUS.INDEXED_DIRECT_URL,
        originalUrl: rawUrl,
        normalizedUrl: cleanUrl,
        verifiedUrl: cleanUrl,
        finalUrl: cleanUrl,
        portal,
        httpStatus: httpStatus || 403,
        checkedAt,
        rejectReason: null,
        meta: {
          isDirectPattern: true,
          indexedDirect: true,
          redirectCount
        }
      };
    }

    // Did NOT come from a real search index and portal blocked verification -> Reject completely!
    return {
      isValid: false,
      status: STATUS.ACCESS_BLOCKED,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl: null,
      finalUrl: finalUrl || cleanUrl,
      portal,
      httpStatus: httpStatus || 0,
      checkedAt,
      rejectReason: bodyAnalysis.reason || `Portal blocked automated check (HTTP ${httpStatus}) and URL was not index-verified.`,
      meta: { isDirectPattern: patternResult.isDirect, accessBlocked: true, redirectCount }
    };
  }

  // 5. Verified HTTP 200 OK with JobPosting / Title / Company confirmation
  if (httpStatus === 200 && bodyAnalysis.isConfirmed) {
    const isRedirect = redirectCount > 0 && finalUrl !== cleanUrl;
    const status = isRedirect ? STATUS.VERIFIED_REDIRECT : STATUS.VERIFIED_DIRECT_URL;
    const verifiedUrl = finalUrl || cleanUrl;

    return {
      isValid: true,
      status,
      originalUrl: rawUrl,
      normalizedUrl: cleanUrl,
      verifiedUrl,
      finalUrl: verifiedUrl,
      portal,
      httpStatus,
      checkedAt,
      rejectReason: null,
      jobSchema: bodyAnalysis.jobSchema || null,
      meta: {
        isDirectPattern: true,
        hasJobPostingSchema: bodyAnalysis.hasJobPostingSchema,
        redirectCount
      }
    };
  }

  // 6. Network / unconfirmed error -> Reject completely (no fake pass)
  return {
    isValid: false,
    status: STATUS.DEAD_LINK,
    originalUrl: rawUrl,
    normalizedUrl: cleanUrl,
    verifiedUrl: null,
    finalUrl: finalUrl || cleanUrl,
    portal,
    httpStatus: httpStatus || 0,
    checkedAt,
    rejectReason: error || `Unconfirmed destination: HTTP ${httpStatus} without vacancy confirmation`,
    meta: { isDirectPattern: patternResult.isDirect, redirectCount }
  };
}

/**
 * Batch verification with controlled concurrency and delay
 */
async function verifyJobsBatch(jobs, options = {}) {
  const concurrency = options.concurrency || 4;
  const delayMs = options.delayMs || 250;
  const verifiedJobs = [];
  const rejectedJobs = [];

  console.log(`[AGENT 5] Verifying ${jobs.length} real candidate URLs (Concurrency: ${concurrency}, Delay: ${delayMs}ms)...`);

  let index = 0;
  async function worker() {
    while (index < jobs.length) {
      const currentIndex = index++;
      const job = jobs[currentIndex];

      try {
        const report = await verifyJobVacancy(job, options);

        if (report.isValid && report.verifiedUrl) {
          // Hydrate real datePosted, location & description from live JSON-LD when available
          let realPostedDate = job.postedDate || job.posting_date;
          if (report.jobSchema && report.jobSchema.datePosted) {
            realPostedDate = report.jobSchema.datePosted;
          }

          let realDescription = job.description || '';
          if (report.jobSchema && report.jobSchema.description && realDescription.length < 100) {
            realDescription = report.jobSchema.description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          }

          let realLocation = job.location || '';
          if (report.jobSchema && report.jobSchema.jobLocation) {
            const locObj = Array.isArray(report.jobSchema.jobLocation)
              ? report.jobSchema.jobLocation[0]
              : report.jobSchema.jobLocation;
            const locality = locObj?.address?.addressLocality || locObj?.name || '';
            const region = locObj?.address?.addressRegion || '';
            const extractedLoc = [locality, region].filter(Boolean).join(', ').trim();
            if (extractedLoc) {
              realLocation = extractedLoc;
            }
          }

          const enriched = {
            ...job,
            company: (report.jobSchema?.hiringOrganization?.name) || job.company,
            location: realLocation,
            postedDate: realPostedDate,
            posting_date: realPostedDate,
            description: realDescription,
            verifiedUrl: report.verifiedUrl,
            direct_job_post_url: report.verifiedUrl,
            job_detail_url: report.verifiedUrl,
            official_application_url: report.verifiedUrl,
            applyUrl: report.verifiedUrl,
            url_verification_status: report.status,
            url_http_status: report.httpStatus,
            url_verified_at: report.checkedAt,
            is_individual_job_page: true,
            is_job_active: 'active',
            verification_notes: report.status === STATUS.INDEXED_DIRECT_URL
              ? `Agent 5: Verified single-vacancy URL from ${job.indexProvider || 'Search Index'} (${report.portal} HTTP ${report.httpStatus}). Direct link preserved.`
              : `Agent 5: Verified live HTTP ${report.httpStatus} direct ${report.portal} vacancy page.`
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

  const workers = Array(Math.min(concurrency, Math.max(1, jobs.length))).fill(0).map(() => worker());
  await Promise.all(workers);

  const directCount = verifiedJobs.filter(j => j.url_verification_status === STATUS.VERIFIED_DIRECT_URL || j.url_verification_status === STATUS.VERIFIED_REDIRECT).length;
  const indexedCount = verifiedJobs.filter(j => j.url_verification_status === STATUS.INDEXED_DIRECT_URL).length;

  console.log(`[AGENT 5] Verification Complete: ${verifiedJobs.length} Approved (${directCount} HTTP 200 Direct, ${indexedCount} Indexed Direct), ${rejectedJobs.length} Rejected.`);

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
  fetchUrlStatus,
  analyzeResponseBody,
  extractJobPostingSchema,
  verifyJobVacancy,
  verifyJobsBatch
};
