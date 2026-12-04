/**
 * URL-First Indexed Job Discovery Agent (`agents/discovery-agent.js`)
 * 
 * Architecture (Bottom-Up URL-First Discovery):
 * Step 1: Discover REAL job URLs from Search Indexes (`site:` queries via Serper / Google CSE / DuckDuckGo fallback)
 *         and Open Live Job APIs/Feeds (Cutshort public feeds, Remotive, Arbeitnow, RemoteOK, Jobicy, Jooble, Adzuna).
 * Step 2: Immediately drop any generic search/listing URL (`/search-jobs`, `/jobs/search`, `-jobs-in-`, etc.).
 * Step 3: Extract real title, company, location, postedDate, skills, and description from live feed/index metadata.
 * 
 * Zero synthetic/template job generators. Zero search-page fallbacks.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { URL } = require('url');
const { isAllowedLocation } = require('../utils/location-filter');

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Split city groups for top portals so Coimbatore & Chennai results aren't crowded out by Bengaluru
const INDEXED_SITE_QUERIES = [
  { portal: 'Naukri', query: 'site:naukri.com/job-listings- ("PHP" OR "Laravel" OR "CodeIgniter") ("Coimbatore" OR "Chennai")' },
  { portal: 'Naukri', query: 'site:naukri.com/job-listings- ("PHP" OR "Laravel" OR "CodeIgniter") ("Bengaluru" OR "Bangalore")' },
  { portal: 'LinkedIn', query: 'site:linkedin.com/jobs/view/ ("PHP" OR "Laravel" OR "CodeIgniter") ("Coimbatore" OR "Chennai")' },
  { portal: 'LinkedIn', query: 'site:linkedin.com/jobs/view/ ("PHP" OR "Laravel" OR "CodeIgniter") ("Bengaluru" OR "Bangalore")' },
  { portal: 'Instahyre', query: 'site:instahyre.com/job- ("PHP" OR "Laravel" OR "CodeIgniter") ("Coimbatore" OR "Chennai" OR "Bengaluru" OR "Bangalore")' },
  { portal: 'Cutshort', query: 'site:cutshort.io/job/ ("PHP" OR "Laravel" OR "CodeIgniter") ("Coimbatore" OR "Chennai" OR "Bengaluru" OR "Bangalore")' },
  { portal: 'Foundit', query: 'site:foundit.in/job/ ("PHP" OR "Laravel" OR "CodeIgniter") ("Coimbatore" OR "Chennai" OR "Bengaluru" OR "Bangalore")' },
  { portal: 'Indeed', query: 'site:in.indeed.com/viewjob ("PHP" OR "Laravel" OR "CodeIgniter") ("Coimbatore" OR "Chennai" OR "Bengaluru" OR "Bangalore")' },
  { portal: 'Hirist', query: 'site:hirist.com/j/ ("PHP" OR "Laravel" OR "CodeIgniter") ("Coimbatore" OR "Chennai" OR "Bengaluru" OR "Bangalore")' },
  { portal: 'Hirist', query: 'site:hirist.tech/j/ ("PHP" OR "Laravel" OR "CodeIgniter") ("Coimbatore" OR "Chennai" OR "Bengaluru" OR "Bangalore")' },
  { portal: 'Wellfound', query: 'site:wellfound.com/jobs/ ("PHP" OR "Laravel" OR "CodeIgniter") ("Coimbatore" OR "Chennai" OR "Bengaluru" OR "Bangalore")' }
];

/**
 * Lightweight .env loader (avoids extra package dependency)
 */
function loadEnvConfig() {
  const envPath = path.join(__dirname, '..', '.env');
  const env = { ...process.env };
  if (fs.existsSync(envPath)) {
    try {
      const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx > 0) {
          const k = trimmed.slice(0, eqIdx).trim();
          let v = trimmed.slice(eqIdx + 1).trim();
          v = v.replace(/^["']|["']$/g, '');
          if (!env[k]) env[k] = v;
        }
      }
    } catch (_) {}
  }
  return env;
}

/**
 * Generic HTTP/HTTPS request helper
 */
function requestUrl(targetUrl, options = {}) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(targetUrl);
      const client = parsed.protocol === 'https:' ? https : http;
      const req = client.request({
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: options.method || 'GET',
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          'Accept': 'application/json, text/html, application/xml, */*',
          'Accept-Language': 'en-US,en;q=0.9',
          ...(options.headers || {})
        },
        timeout: options.timeoutMs || 9000
      }, (res) => {
        // Handle single redirect if needed
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && (options.redirectsLeft ?? 3) > 0) {
          res.resume();
          const next = new URL(res.headers.location, targetUrl).toString();
          return resolve(requestUrl(next, { ...options, redirectsLeft: (options.redirectsLeft ?? 3) - 1 }));
        }
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ statusCode: res.statusCode, body, finalUrl: targetUrl }));
      });

      req.on('timeout', () => {
        req.destroy();
        resolve({ statusCode: 408, body: '', error: 'Timeout' });
      });
      req.on('error', (err) => {
        resolve({ statusCode: 0, body: '', error: err.message });
      });

      if (options.body) {
        req.write(options.body);
      }
      req.end();
    } catch (err) {
      resolve({ statusCode: 0, body: '', error: err.message });
    }
  });
}

function stripHtml(html = '') {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Checks whether a URL looks like a generic search page rather than a direct job post
 */
function isGenericSearchUrl(rawUrl = '') {
  const lower = rawUrl.toLowerCase();
  const badSubstrings = [
    '/search-jobs',
    '/jobs/search',
    '/jobs-in-',
    '-jobs-in-',
    '/srp/results',
    '/category/',
    '/browse-jobs',
    '/login',
    '/authwall'
  ];
  for (const s of badSubstrings) {
    if (lower.includes(s)) {
      if ((lower.includes('jk=') || lower.includes('currentjobid=')) && !lower.includes('/search-jobs')) {
        return false;
      }
      return true;
    }
  }
  return false;
}

/**
 * Parses company & clean title from typical search result titles
 * e.g. "Senior PHP Developer - Razorpay | LinkedIn" or "Backend Engineer at Chargebee - Instahyre"
 */
function parseSearchResultMetadata(rawTitle = '', snippet = '', portal = '', urlHint = '') {
  let cleanTitle = rawTitle
    .replace(/\s*\|\s*(LinkedIn|Naukri\.com|Naukri|Instahyre|Cutshort|Hirist\.tech|Hirist\.com|Hirist|Indeed).*$/i, '')
    .replace(/\s*-\s*\d+\s*to\s*\d+\s*years?.*$/i, '')
    .replace(/\s*-\s*(Naukri\.com|Instahyre|Cutshort|Hirist).*$/i, '')
    .replace(/\s*\.\.\.$/i, '')
    .trim();

  let company = '';
  const jobAtMatch = cleanTitle.match(/^(.+?)\s+job\s+at\s+([^|-]+)$/i);
  const atMatch = cleanTitle.match(/^(.+?)\s+at\s+([^|-]+)$/i);
  const hiringMatch = cleanTitle.match(/^(.+?)\s+hiring\s+(.+?)(?:\s+in\s+(.+))?$/i);
  const segments = cleanTitle.split(/\s+-\s+/).map(s => s.trim()).filter(Boolean);

  const looksLikeCityList = (s) => /^(?:[a-z\s]+,\s*)*?(?:bengaluru|bangalore|chennai|coimbatore|hyderabad|pune|mumbai|delhi|remote)(?:\s*,\s*[a-z\s]+)*$/i.test(s);
  const looksLikeExp = (s) => /^\d+\s*to\s*\d+\s*years?/i.test(s);
  const looksLikeJobTitle = (s) => /\b(php|laravel|codeigniter|developer|engineer|programmer|lead|full\s*stack|backend|software)\b/i.test(s);

  if (jobAtMatch) {
    cleanTitle = jobAtMatch[1].trim();
    company = jobAtMatch[2].trim();
  } else if (hiringMatch) {
    company = hiringMatch[1].trim();
    cleanTitle = hiringMatch[2].trim();
  } else if (atMatch) {
    cleanTitle = atMatch[1].trim();
    company = atMatch[2].trim();
  } else if (segments.length >= 2) {
    const filtered = segments.filter(seg => !looksLikeExp(seg) && !looksLikeCityList(seg));
    if (filtered.length >= 2) {
      if (portal === 'Hirist' && !looksLikeJobTitle(filtered[0])) {
        company = filtered[0];
        cleanTitle = filtered.slice(1).join(' - ');
      } else {
        cleanTitle = filtered[0];
        const last = filtered[filtered.length - 1];
        if (!looksLikeJobTitle(last)) {
          company = last;
        }
      }
    } else if (filtered.length === 1) {
      cleanTitle = filtered[0];
    }
  }

  // Fallback company lookup from snippet
  if ((!company || looksLikeCityList(company) || looksLikeExp(company)) && snippet) {
    const compMatch = snippet.match(/(?:at|for)\s+([A-Z][A-Za-z0-9.& ]{2,35}?)(?:\s+in\s+|\s+for\s+|\.|,|\s+-)/);
    if (compMatch && !looksLikeCityList(compMatch[1])) {
      company = compMatch[1].trim();
    }
  }

  // Extract location strictly for target hubs or detected city (checks title, snippet, and URL slug)
  const combined = `${rawTitle} ${snippet} ${urlHint.replace(/[-/_]/g, ' ')}`;
  const locHits = [];
  for (const city of [
    'Coimbatore', 'Kovai', 'Saravanampatti', 'Peelamedu',
    'Chennai', 'Madras', 'Siruseri', 'OMR', 'Sholinganallur', 'Guindy', 'Thoraipakkam', 'Porur',
    'Bengaluru', 'Bangalore', 'Whitefield', 'Electronic City', 'Koramangala', 'HSR Layout', 'Indiranagar', 'Marathahalli', 'Manyata',
    'Hyderabad', 'Pune', 'Mumbai', 'Delhi', 'Gurugram', 'Noida', 'Remote'
  ]) {
    if (new RegExp(`\\b${city}\\b`, 'i').test(combined)) {
      locHits.push(city);
    }
  }
  const location = locHits.length > 0 ? [...new Set(locHits)].slice(0, 2).join(' / ') : 'Unspecified';

  // Extract relative posted date hints from snippet
  let postedDate = 'Recent';
  const relMatch = snippet.match(/\b(\d+\s+(?:hour|day|week)s?\s+ago|today|yesterday|just\s+now)\b/i);
  if (relMatch) {
    postedDate = relMatch[1];
  } else {
    const isoMatch = snippet.match(/\b(202\d-\d{2}-\d{2})\b/);
    if (isoMatch) postedDate = isoMatch[1];
  }

  return {
    title: cleanTitle || rawTitle,
    company: company || `${portal} Employer`,
    location,
    postedDate
  };
}

/**
 * Unwraps Google `/goto?url=...` redirect links returned by Serper API
 */
function unwrapGoogleGotoUrl(rawLink = '') {
  if (!rawLink || !rawLink.includes('google.com/goto')) {
    return Promise.resolve(rawLink);
  }
  return new Promise((resolve) => {
    try {
      const u = new URL(rawLink);
      const req = https.get({
        hostname: u.hostname,
        path: u.pathname + u.search,
        headers: { 'User-Agent': BROWSER_USER_AGENT },
        timeout: 6000
      }, (res) => {
        res.resume();
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          return resolve(res.headers.location);
        }
        resolve(rawLink);
      });
      req.on('timeout', () => { req.destroy(); resolve(rawLink); });
      req.on('error', () => resolve(rawLink));
    } catch (_) {
      resolve(rawLink);
    }
  });
}

/**
 * Provider 1: Serper.dev Google Search Index API (requires SERPER_API_KEY in .env)
 */
async function querySerperIndex(siteItem, apiKey) {
  // tbs: 'qdr:m' restricts Google Index results to the past 30 days
  const payload = JSON.stringify({ q: siteItem.query, gl: 'in', num: 10, tbs: 'qdr:m' });
  const res = await requestUrl('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'X-API-KEY': apiKey,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    },
    body: payload
  });

  if (res.statusCode !== 200 || !res.body) return [];
  try {
    const data = JSON.parse(res.body);
    const organic = Array.isArray(data.organic) ? data.organic : [];
    const results = [];

    for (const item of organic) {
      if (!item.link) continue;
      const resolvedLink = await unwrapGoogleGotoUrl(item.link);
      if (!resolvedLink || isGenericSearchUrl(resolvedLink) || resolvedLink.includes('google.com/goto')) {
        continue;
      }

      const meta = parseSearchResultMetadata(item.title || '', item.snippet || '', siteItem.portal, resolvedLink);
      results.push({
        title: meta.title,
        company: meta.company,
        location: meta.location,
        url: resolvedLink,
        postedDate: item.date || meta.postedDate,
        description: item.snippet || '',
        portal: siteItem.portal,
        source: siteItem.portal,
        discoveredFromIndex: true,
        indexProvider: 'Serper'
      });
    }

    return results;
  } catch (_) {
    return [];
  }
}

/**
 * Provider 2: Google Custom Search JSON API (requires GOOGLE_CSE_API_KEY & GOOGLE_CSE_CX)
 */
async function queryGoogleCSE(siteItem, apiKey, cx) {
  const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(apiKey)}&cx=${encodeURIComponent(cx)}&q=${encodeURIComponent(siteItem.query)}&num=10`;
  const res = await requestUrl(url);
  if (res.statusCode !== 200 || !res.body) return [];
  try {
    const data = JSON.parse(res.body);
    const items = Array.isArray(data.items) ? data.items : [];
    return items
      .filter(item => item.link && !isGenericSearchUrl(item.link))
      .map(item => {
        const meta = parseSearchResultMetadata(item.title || '', item.snippet || '', siteItem.portal);
        return {
          title: meta.title,
          company: meta.company,
          location: meta.location,
          url: item.link,
          postedDate: meta.postedDate,
          description: item.snippet || '',
          portal: siteItem.portal,
          source: siteItem.portal,
          discoveredFromIndex: true,
          indexProvider: 'GoogleCSE'
        };
      });
  } catch (_) {
    return [];
  }
}

/**
 * Provider 3: Free DuckDuckGo HTML Search Fallback (when no Serper/CSE key is configured)
 * Respects anti-bot challenges cleanly without solving or bypassing CAPTCHAs.
 */
async function queryDuckDuckGoFallback(siteItem) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(siteItem.query)}`;
  const res = await requestUrl(url, { timeoutMs: 7000 });

  if (res.statusCode !== 200 || !res.body) {
    return { blocked: true, results: [] };
  }

  // Stop immediately if DDG serves a bot/CAPTCHA challenge
  if (/anomaly-modal|captcha|challenge/i.test(res.body)) {
    return { blocked: true, results: [] };
  }

  const results = [];
  const blockRegex = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/gi;
  let match;
  while ((match = blockRegex.exec(res.body)) !== null) {
    let href = match[1] || '';
    // Unwrap DDG redirect parameter uddg=
    if (href.includes('uddg=')) {
      try {
        const u = new URL(href.startsWith('http') ? href : `https://duckduckgo.com${href}`);
        href = u.searchParams.get('uddg') || href;
      } catch (_) {}
    }
    if (!href.startsWith('http') || isGenericSearchUrl(href)) continue;

    const rawTitle = stripHtml(match[2] || '');
    const snippet = stripHtml(match[3] || '');
    const meta = parseSearchResultMetadata(rawTitle, snippet, siteItem.portal);

    results.push({
      title: meta.title,
      company: meta.company,
      location: meta.location,
      url: href,
      postedDate: meta.postedDate,
      description: snippet,
      portal: siteItem.portal,
      source: siteItem.portal,
      discoveredFromIndex: true,
      indexProvider: 'DuckDuckGo'
    });
  }

  return { blocked: false, results };
}

/**
 * Channel A Runner: Queries Search Indexes for real indexed direct vacancy URLs
 */
async function discoverFromSearchIndexes(env) {
  const serperKey = env.SERPER_API_KEY || '';
  const cseKey = env.GOOGLE_CSE_API_KEY || '';
  const cseCx = env.GOOGLE_CSE_CX || '';

  const discovered = [];

  if (serperKey) {
    console.log('[DISCOVERY - INDEX] Querying Serper Google Search API with site: operators...');
    const batches = await Promise.allSettled(INDEXED_SITE_QUERIES.map(q => querySerperIndex(q, serperKey)));
    batches.forEach((b, i) => {
      if (b.status === 'fulfilled') {
        console.log(`[DISCOVERY - Serper:${INDEXED_SITE_QUERIES[i].portal}] Indexed URLs found: ${b.value.length}`);
        discovered.push(...b.value);
      }
    });
    return discovered;
  }

  if (cseKey && cseCx) {
    console.log('[DISCOVERY - INDEX] Querying Google Custom Search API with site: operators...');
    const batches = await Promise.allSettled(INDEXED_SITE_QUERIES.map(q => queryGoogleCSE(q, cseKey, cseCx)));
    batches.forEach((b, i) => {
      if (b.status === 'fulfilled') {
        console.log(`[DISCOVERY - CSE:${INDEXED_SITE_QUERIES[i].portal}] Indexed URLs found: ${b.value.length}`);
        discovered.push(...b.value);
      }
    });
    return discovered;
  }

  // Free DuckDuckGo HTML fallback (one probe first to respect rate limits / bot gates)
  console.log('[DISCOVERY - INDEX] No SERPER_API_KEY/GOOGLE_CSE_API_KEY set; trying free DuckDuckGo index fallback...');
  for (const siteItem of INDEXED_SITE_QUERIES) {
    const out = await queryDuckDuckGoFallback(siteItem);
    if (out.blocked) {
      console.warn('[DISCOVERY - DDG] Search index presented bot challenge; stopping DDG queries cleanly. Set SERPER_API_KEY in .env for unlimited Google site: discovery.');
      break;
    }
    console.log(`[DISCOVERY - DDG:${siteItem.portal}] Indexed URLs found: ${out.results.length}`);
    discovered.push(...out.results);
  }

  return discovered;
}

/**
 * Channel B1: Live Cutshort Public Job Feeds (Real single-job URLs with 200 OK + Schema.org JobPosting)
 */
async function fetchCutshortLiveFeed() {
  const feedSlugs = [
    'php-jobs',
    'laravel-jobs',
    'codeigniter-jobs',
    'full-stack-developer-jobs',
    'backend-developer-jobs',
    'react-js-jobs',
    'php-jobs-in-chennai',
    'php-jobs-in-coimbatore',
    'laravel-jobs-in-chennai',
    'laravel-jobs-in-coimbatore',
    'full-stack-developer-jobs-in-bangalore',
    'full-stack-developer-jobs-in-chennai',
    'backend-developer-jobs-in-bangalore',
    'backend-developer-jobs-in-chennai',
    'react-js-jobs-in-bangalore',
    'react-js-jobs-in-chennai'
  ];

  const collected = [];
  const seenUrls = new Set();

  for (const slug of feedSlugs) {
    const feedUrl = `https://cutshort.io/jobs/${slug}`;
    const res = await requestUrl(feedUrl, { timeoutMs: 10000 });
    if (res.statusCode !== 200 || !res.body) continue;

    const match = res.body.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) continue;

    try {
      const nextData = JSON.parse(match[1]);
      const jobs = nextData?.props?.pageProps?.dehydratedState?.queries?.[0]?.state?.data?.data?.pageData?.jobs;
      if (!Array.isArray(jobs)) continue;

      for (const item of jobs) {
        const directUrl = item.publicUrl || '';
        if (!directUrl.includes('cutshort.io/job/') || isGenericSearchUrl(directUrl)) continue;
        if (seenUrls.has(directUrl)) continue;
        seenUrls.add(directUrl);

        const title = item.headline || item.title || '';
        const company = item.companyDetails?.name || '';
        if (!title || !company) continue;

        const cleanDesc = stripHtml(item.sanitizedComment || '');
        const skills = Array.isArray(item.allSkills) ? item.allSkills : [];
        const skillText = `${title} ${skills.join(' ')} ${cleanDesc}`.toLowerCase();

        // Keep roles relevant to Nishanth's profile (PHP, Laravel, CodeIgniter, MySQL, React, Full Stack / Backend / ERP)
        const isTechMatch = /\b(php|laravel|codeigniter|mysql|full[- ]?stack|backend|react)\b/i.test(skillText);
        if (!isTechMatch) continue;

        // Format experience and location from live listing fields
        const minExp = item.expRange?.min;
        const maxExp = item.expRange?.max;
        const experience = (minExp !== undefined && maxExp !== undefined) ? `${minExp}–${maxExp} Years Exp` : 'Tech Role';

        let location = item.locationsText || (Array.isArray(item.locations) && item.locations.length ? item.locations.join(' / ') : '');
        if (!location) {
          const locHint = cleanDesc.match(/Location:\s*([^\n.;]{2,45})/i);
          if (locHint) location = locHint[1].trim();
        }
        if (!location && item.remoteType) {
          location = item.remoteType;
        }
        if (!location) {
          location = 'Unspecified';
        }

        const salary = item.salaryRangeText || (item.salaryRange?.min ? `₹${Math.round(item.salaryRange.min / 100000)}L+ / year` : 'Competitive');

        collected.push({
          title,
          company,
          companyWebsite: item.companyDetails?.website || '',
          location,
          url: directUrl,
          postedDate: 'Recent', // Will be hydrated by Agent 5 from live JSON-LD datePosted
          salary,
          experience,
          skills: skills.slice(0, 8),
          description: cleanDesc.slice(0, 1200),
          portal: 'Cutshort',
          source: 'Cutshort',
          discoveredFromFeed: true
        });
      }
    } catch (_) {}
  }

  console.log(`[DISCOVERY - Cutshort Live] Retrieved ${collected.length} real single-vacancy URLs.`);
  return collected;
}

/**
 * Channel B2: Remotive Public API (Real remote vacancies)
 */
async function fetchRemotiveLiveFeed() {
  const queries = ['php', 'laravel', 'full stack'];
  const collected = [];
  const seenUrls = new Set();

  for (const q of queries) {
    const res = await requestUrl(`https://remotive.com/api/remote-jobs?search=${encodeURIComponent(q)}`, { timeoutMs: 8000 });
    if (res.statusCode !== 200 || !res.body) continue;

    try {
      const data = JSON.parse(res.body);
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];
      for (const item of jobs) {
        if (!item.url || seenUrls.has(item.url) || isGenericSearchUrl(item.url)) continue;

        const cleanDesc = stripHtml(item.description || '');
        const tags = Array.isArray(item.tags) ? item.tags : [];
        const titleAndTags = `${item.title} ${tags.join(' ')}`.toLowerCase();

        // Require tech stack match in title/tags OR explicit PHP/Laravel/CodeIgniter mention
        const hasCoreMatch = /\b(php|laravel|codeigniter|wordpress|react|full[- ]?stack|backend|software developer)\b/i.test(titleAndTags) ||
                             /\b(php|laravel|codeigniter)\b/i.test(cleanDesc);
        if (!hasCoreMatch) continue;
        if (/customer service|copywriter|patient care|office assistant|freelance writer|inside sales|service desk/i.test(item.title || '')) {
          continue;
        }

        seenUrls.add(item.url);
        collected.push({
          title: item.title,
          company: item.company_name,
          location: item.candidate_required_location || 'Remote',
          url: item.url,
          postedDate: item.publication_date ? item.publication_date.split('T')[0] : 'Today',
          salary: item.salary || 'Competitive',
          experience: '4–6 Years Exp',
          skills: tags.length ? tags.slice(0, 8) : ['PHP', 'Web Development', 'REST API'],
          description: cleanDesc.slice(0, 1200),
          portal: 'Remotive',
          source: 'Remotive',
          discoveredFromFeed: true
        });
      }
    } catch (_) {}
  }

  console.log(`[DISCOVERY - Remotive API] Retrieved ${collected.length} real engineering vacancies.`);
  return collected;
}

/**
 * Channel B3: Arbeitnow Public API
 */
async function fetchArbeitnowLiveFeed() {
  const collected = [];
  const seenUrls = new Set();

  for (const page of [1, 2]) {
    const res = await requestUrl(`https://www.arbeitnow.com/api/job-board-api?page=${page}`, { timeoutMs: 8000 });
    if (res.statusCode !== 200 || !res.body) continue;

    try {
      const data = JSON.parse(res.body);
      const jobs = Array.isArray(data.data) ? data.data : [];
      for (const item of jobs) {
        if (!item.url || seenUrls.has(item.url) || isGenericSearchUrl(item.url)) continue;

        const cleanDesc = stripHtml(item.description || '');
        const tags = Array.isArray(item.tags) ? item.tags : [];
        const titleAndTags = `${item.title} ${tags.join(' ')}`.toLowerCase();

        const hasCoreMatch = /\b(php|laravel|codeigniter|react|full[- ]?stack|backend developer|web developer)\b/i.test(titleAndTags) ||
                             /\b(php|laravel|codeigniter)\b/i.test(cleanDesc);
        if (!hasCoreMatch) continue;
        if (/optics|laser|account manager|research engineer|pretraining|nurse|marketing|sales/i.test(item.title || '')) {
          continue;
        }
        // Keep remote or India-compatible roles
        const locLower = (item.location || '').toLowerCase();
        if (!item.remote && !locLower.includes('india') && !locLower.includes('remote')) {
          continue;
        }

        seenUrls.add(item.url);
        const postedIso = item.created_at ? new Date(item.created_at * 1000).toISOString().split('T')[0] : 'Today';

        collected.push({
          title: item.title,
          company: item.company_name,
          location: item.remote ? `Remote / ${item.location || 'Worldwide'}` : (item.location || 'Remote'),
          url: item.url,
          postedDate: postedIso,
          salary: 'Competitive',
          experience: '4–6 Years Exp',
          skills: tags.length ? tags.slice(0, 8) : ['Backend', 'Web Development'],
          description: cleanDesc.slice(0, 1200),
          portal: 'Arbeitnow',
          source: 'Arbeitnow',
          discoveredFromFeed: true
        });
      }
    } catch (_) {}
  }

  console.log(`[DISCOVERY - Arbeitnow API] Retrieved ${collected.length} real engineering vacancies.`);
  return collected;
}

/**
 * Channel B4: RemoteOK & Jobicy Public APIs
 */
async function fetchRemoteOKAndJobicy() {
  const collected = [];
  const seenUrls = new Set();

  // RemoteOK
  for (const tag of ['php', 'laravel']) {
    const res = await requestUrl(`https://remoteok.com/api?tag=${tag}`, { timeoutMs: 8000 });
    if (res.statusCode === 200 && res.body) {
      try {
        const parsed = JSON.parse(res.body);
        const items = Array.isArray(parsed) ? parsed.slice(1) : [];
        for (const item of items) {
          const url = item.url || '';
          if (!url.startsWith('http') || seenUrls.has(url) || isGenericSearchUrl(url)) continue;
          const title = item.position || item.title || '';
          if (!title || /video editor|fresher/i.test(title)) continue;
          const cleanDesc = stripHtml(item.description || '');
          if (!/\b(php|laravel|react|mysql|full[- ]?stack|backend|software)\b/i.test(`${title} ${(item.tags || []).join(' ')} ${cleanDesc}`)) continue;

          seenUrls.add(url);
          collected.push({
            title,
            company: item.company || 'Remote Employer',
            location: item.location || 'Remote (Worldwide)',
            url,
            postedDate: item.date ? item.date.split('T')[0] : 'Today',
            salary: item.salary_min ? `$${item.salary_min}+` : 'Competitive',
            experience: '4–6 Years Exp',
            skills: Array.isArray(item.tags) ? item.tags.slice(0, 8) : ['PHP', 'Remote'],
            description: cleanDesc.slice(0, 1200),
            portal: 'RemoteOK',
            source: 'RemoteOK',
            discoveredFromFeed: true
          });
        }
      } catch (_) {}
    }
  }

  // Jobicy
  const jobicyRes = await requestUrl('https://jobicy.com/api/v2/remote-jobs?count=50', { timeoutMs: 8000 });
  if (jobicyRes.statusCode === 200 && jobicyRes.body) {
    try {
      const data = JSON.parse(jobicyRes.body);
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];
      for (const item of jobs) {
        if (!item.url || seenUrls.has(item.url) || isGenericSearchUrl(item.url)) continue;
        const cleanDesc = stripHtml(item.jobDescription || '');
        const hay = `${item.jobTitle} ${cleanDesc}`.toLowerCase();
        if (!/\b(php|laravel|codeigniter|mysql|react|full[- ]?stack)\b/i.test(hay)) continue;

        seenUrls.add(item.url);
        collected.push({
          title: item.jobTitle,
          company: item.companyName,
          location: item.jobGeo || 'Remote',
          url: item.url,
          postedDate: item.pubDate ? item.pubDate.split(' ')[0] : 'Today',
          salary: 'Competitive',
          experience: '4–6 Years Exp',
          skills: ['PHP', 'Backend', 'Full Stack'],
          description: cleanDesc.slice(0, 1200),
          portal: 'Jobicy',
          source: 'Jobicy',
          discoveredFromFeed: true
        });
      }
    } catch (_) {}
  }

  console.log(`[DISCOVERY - RemoteOK/Jobicy] Retrieved ${collected.length} real remote vacancies.`);
  return collected;
}

/**
 * Channel B5: Optional Jooble & Adzuna APIs (when credentials are in .env)
 */
async function fetchJoobleAndAdzuna(env) {
  const collected = [];

  if (env.JOOBLE_API_KEY) {
    for (const kw of ['PHP Laravel', 'PHP']) {
      const payload = JSON.stringify({ keywords: kw, location: 'India' });
      const res = await requestUrl(`https://jooble.org/api/${env.JOOBLE_API_KEY}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        body: payload
      });
      if (res.statusCode === 200 && res.body) {
        try {
          const data = JSON.parse(res.body);
          for (const item of (data.jobs || [])) {
            if (!item.link || isGenericSearchUrl(item.link)) continue;
            const snippetText = stripHtml(item.snippet || '');
            const combinedLoc = `${item.location || ''} ${snippetText}`;
            if (!isAllowedLocation(combinedLoc)) continue;
            collected.push({
              title: item.title,
              company: item.company || 'Jooble Employer',
              location: isAllowedLocation(item.location || '') ? item.location : combinedLoc,
              url: item.link,
              postedDate: item.updated ? item.updated.split('T')[0] : 'Today',
              salary: item.salary || 'Competitive',
              experience: '4–6 Years Exp',
              skills: ['PHP', 'Laravel'],
              description: snippetText,
              portal: item.source || 'Jooble',
              source: item.source || 'Jooble',
              discoveredFromIndex: true
            });
          }
        } catch (_) {}
      }
    }
  }

  if (env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY) {
    for (const targetCity of ['Coimbatore', 'Chennai', 'Bangalore']) {
      const url = `https://api.adzuna.com/v1/api/jobs/in/search/1?app_id=${encodeURIComponent(env.ADZUNA_APP_ID)}&app_key=${encodeURIComponent(env.ADZUNA_APP_KEY)}&what=PHP%20Laravel&where=${encodeURIComponent(targetCity)}&results_per_page=20`;
      const res = await requestUrl(url);
      if (res.statusCode === 200 && res.body) {
        try {
          const data = JSON.parse(res.body);
          for (const item of (data.results || [])) {
            if (!item.redirect_url || isGenericSearchUrl(item.redirect_url)) continue;
            const loc = item.location?.display_name || targetCity;
            if (!isAllowedLocation(loc)) continue;
            collected.push({
              title: item.title,
              company: item.company?.display_name || 'Employer',
              location: loc,
              url: item.redirect_url,
              postedDate: item.created ? item.created.split('T')[0] : 'Today',
              salary: item.salary_min ? `₹${Math.round(item.salary_min)}/yr` : 'Competitive',
              experience: '4–6 Years Exp',
              skills: ['PHP', 'Laravel', 'MySQL'],
              description: stripHtml(item.description || ''),
              portal: 'Adzuna',
              source: 'Adzuna',
              discoveredFromFeed: true
            });
          }
        } catch (_) {}
      }
    }
  }

  return collected;
}

/**
 * Main URL-First Discovery Entry Point
 * Gathers ONLY real single-vacancy URLs from search indexes + live public APIs.
 */
async function discoverRealJobUrls() {
  const env = loadEnvConfig();
  console.log('[DISCOVERY AGENT] Starting URL-first job discovery across search indexes & live job APIs...');

  const results = await Promise.allSettled([
    discoverFromSearchIndexes(env),
    fetchCutshortLiveFeed(),
    fetchRemotiveLiveFeed(),
    fetchArbeitnowLiveFeed(),
    fetchRemoteOKAndJobicy(),
    fetchJoobleAndAdzuna(env)
  ]);

  const rawPool = [];
  for (const r of results) {
    if (r.status === 'fulfilled' && Array.isArray(r.value)) {
      rawPool.push(...r.value);
    }
  }

  // Deduplicate by normalized canonical URL and strictly drop generic search URLs
  const seen = new Set();
  const uniqueRealJobs = [];
  for (const job of rawPool) {
    if (!job.url || isGenericSearchUrl(job.url)) continue;
    const cleanKey = job.url.split('?')[0].toLowerCase().replace(/\/+$/, '');
    if (seen.has(cleanKey)) continue;
    seen.add(cleanKey);
    uniqueRealJobs.push(job);
  }

  console.log(`[DISCOVERY AGENT] Total unique single-vacancy candidate URLs discovered: ${uniqueRealJobs.length}`);
  return uniqueRealJobs;
}

module.exports = {
  discoverRealJobUrls,
  isGenericSearchUrl,
  INDEXED_SITE_QUERIES
};
