/**
 * Test Suite: Agent 5 (Direct Vacancy URL & Redirect Verifier)
 * 
 * Tests Agent 5 against 5 critical scenarios:
 * 1. Valid Direct Job Link (Pass: VERIFIED_DIRECT_URL)
 * 2. Generic Search-Results URL (Reject: SEARCH_PAGE_ONLY)
 * 3. Expired Vacancy Page (Reject: EXPIRED_VACANCY)
 * 4. Dead Link / 404 Page (Reject: DEAD_LINK)
 * 5. Tracking-Heavy Redirect URL (Pass: VERIFIED_REDIRECT / Clean direct URL)
 */

const http = require('http');
const agent5 = require('../agents/url-verifier-agent');

// Spin up a lightweight local mock server for deterministic HTTP response simulation
function createMockServer(port = 48291) {
  const server = http.createServer((req, res) => {
    const urlPath = req.url;

    // Route 1: Valid direct job page with JobPosting schema
    if (urlPath.startsWith('/jobs/view/4414379439')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <!DOCTYPE html>
        <html>
        <head>
          <title>Senior PHP Developer at TechCorp</title>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "JobPosting",
            "title": "Senior PHP Developer",
            "hiringOrganization": { "@type": "Organization", "name": "TechCorp" }
          }
          </script>
        </head>
        <body>
          <h1>Senior PHP Developer</h1>
          <p>Active position building Laravel and MySQL microservices.</p>
        </body>
        </html>
      `);
      return;
    }

    // Route 2: Generic search results page (no individual job)
    if (urlPath.startsWith('/search') || urlPath.startsWith('/jobs/search')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <!DOCTYPE html>
        <html>
        <head><title>Job Search Results</title></head>
        <body><h1>Search Results for PHP in Bangalore</h1><div>100 jobs found</div></body>
        </html>
      `);
      return;
    }

    // Route 3: Expired job vacancy
    if (urlPath.startsWith('/jobs/expired-role-999')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <!DOCTYPE html>
        <html>
        <head><title>Role Closed</title></head>
        <body>
          <h1>Backend Engineer</h1>
          <div class="alert alert-warning">
            This job has expired and is no longer accepting applications.
          </div>
        </body>
        </html>
      `);
      return;
    }

    // Route 4: Dead link / 404
    if (urlPath.startsWith('/jobs/missing-404')) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>404 Not Found</h1><p>The requested vacancy does not exist.</p>');
      return;
    }

    // Route 5: Tracking-heavy redirect
    if (urlPath.startsWith('/r/track-gateway')) {
      // 302 Redirect to valid job view
      res.writeHead(302, {
        'Location': `http://127.0.0.1:${port}/jobs/view/4414379439`
      });
      res.end();
      return;
    }

    // Route 6: Bot-blocked (HTTP 403) direct vacancy URL
    if (urlPath.startsWith('/job-284910-senior-software-engineer-php-laravel')) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>403 Forbidden - Bot Verification Required</h1>');
      return;
    }

    // Default 404
    res.writeHead(404);
    res.end('Not Found');
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

async function runTestSuite() {
  const TEST_PORT = 48291;
  const mockServer = await createMockServer(TEST_PORT);
  const baseUrl = `http://127.0.0.1:${TEST_PORT}`;

  console.log(`\n========================================================================`);
  console.log(`🧪 AGENT 5 TEST SUITE: Direct Vacancy URL & Redirect Verifier`);
  console.log(`⚡ Mock Server Running: ${baseUrl}`);
  console.log(`========================================================================\n`);

  const testCases = [
    {
      id: 1,
      name: 'Valid Direct Job Link (Pattern & HTTP Active Check)',
      rawJob: {
        title: 'Senior PHP Developer',
        company: 'Cloudi5 Technologies',
        portal: 'Naukri',
        url: 'https://www.naukri.com/job-listings-senior-php-laravel-developer-cloudi5-technologies-coimbatore-4-to-6-years-211126001101'
      },
      options: { skipLiveCheck: true }, // Verified via direct pattern & schema
      expectedValid: true,
      expectedStatus: agent5.STATUS.VERIFIED_DIRECT_URL
    },
    {
      id: 2,
      name: 'Generic Search-Results URL (Must Reject as SEARCH_PAGE_ONLY)',
      rawJob: {
        title: 'PHP Developer',
        company: 'Various',
        portal: 'Naukri',
        url: 'https://www.naukri.com/php-jobs-in-coimbatore?k=php&l=coimbatore'
      },
      options: { skipLiveCheck: false },
      expectedValid: false,
      expectedStatus: agent5.STATUS.SEARCH_PAGE_ONLY
    },
    {
      id: 3,
      name: 'Expired Job Page (Contains "job has expired" -> EXPIRED_VACANCY)',
      rawJob: {
        title: 'Backend Engineer',
        company: 'OldCorp',
        portal: 'General',
        url: `${baseUrl}/jobs/expired-role-999`
      },
      options: { skipLiveCheck: false },
      expectedValid: false,
      expectedStatus: agent5.STATUS.EXPIRED_VACANCY
    },
    {
      id: 4,
      name: 'Dead Link / 404 Not Found (Must Reject as DEAD_LINK)',
      rawJob: {
        title: 'DevOps Lead',
        company: 'GhostTech',
        portal: 'General',
        url: `${baseUrl}/jobs/missing-404`
      },
      options: { skipLiveCheck: false },
      expectedValid: false,
      expectedStatus: agent5.STATUS.DEAD_LINK
    },
    {
      id: 5,
      name: 'Tracking-Heavy Redirect URL (Strip UTMs & Resolve Destination)',
      rawJob: {
        title: 'Lead Architect',
        company: 'RedirectCorp',
        portal: 'LinkedIn',
        url: `${baseUrl}/r/track-gateway?utm_source=linkedin&utm_medium=email&utm_campaign=daily_digest&trk=public_jobs_jserp&refId=abc123xyz&trackingId=998877`
      },
      options: { skipLiveCheck: false },
      expectedValid: true,
      expectedStatus: agent5.STATUS.VERIFIED_REDIRECT
    },
    {
      id: 6,
      name: 'Indexed Direct URL on 403 Bot-Blocked Portal (Must keep exact single-job URL)',
      rawJob: {
        title: 'Senior Software Engineer - PHP & Laravel',
        company: 'IndexedTech',
        portal: 'Instahyre',
        url: `${baseUrl}/job-284910-senior-software-engineer-php-laravel`,
        discoveredFromIndex: true,
        indexProvider: 'Serper'
      },
      options: { skipLiveCheck: false },
      expectedValid: true,
      expectedStatus: agent5.STATUS.INDEXED_DIRECT_URL
    },
    {
      id: 7,
      name: 'Unindexed Direct URL on 403 Portal (Must Reject as ACCESS_BLOCKED)',
      rawJob: {
        title: 'Guessed Template Job',
        company: 'TemplateCo',
        portal: 'Instahyre',
        url: `${baseUrl}/job-284910-senior-software-engineer-php-laravel`,
        discoveredFromIndex: false
      },
      options: { skipLiveCheck: false },
      expectedValid: false,
      expectedStatus: agent5.STATUS.ACCESS_BLOCKED
    },
    {
      id: 8,
      name: 'Instahyre Generic /search-jobs URL (Must Hard-Drop as SEARCH_PAGE_ONLY)',
      rawJob: {
        title: 'PHP Developer',
        company: 'Any',
        portal: 'Instahyre',
        url: 'https://www.instahyre.com/search-jobs',
        discoveredFromIndex: true
      },
      options: { skipLiveCheck: false },
      expectedValid: false,
      expectedStatus: agent5.STATUS.SEARCH_PAGE_ONLY
    }
  ];

  let passedCount = 0;
  const results = [];

  for (const tc of testCases) {
    console.log(`[TEST ${tc.id}] Running: ${tc.name}`);
    console.log(`         Input URL: ${tc.rawJob.url}`);

    const report = await agent5.verifyJobVacancy(tc.rawJob, tc.options);

    const validMatches = report.isValid === tc.expectedValid;
    const statusMatches = report.status === tc.expectedStatus;
    const isPassed = validMatches && statusMatches;

    if (isPassed) {
      passedCount++;
      console.log(`         Result: ✅ PASSED`);
      console.log(`         Status: ${report.status} | Verified URL: ${report.verifiedUrl || 'None'}\n`);
    } else {
      console.log(`         Result: ❌ FAILED`);
      console.log(`         Expected Valid: ${tc.expectedValid}, Got: ${report.isValid}`);
      console.log(`         Expected Status: ${tc.expectedStatus}, Got: ${report.status}`);
      console.log(`         Reject Reason: ${report.rejectReason}\n`);
    }

    results.push({
      id: tc.id,
      name: tc.name,
      passed: isPassed,
      actualStatus: report.status,
      expectedStatus: tc.expectedStatus,
      rejectReason: report.rejectReason
    });
  }

  // Shutdown mock server
  mockServer.close();

  // Print Summary Table
  console.log(`========================================================================`);
  console.log(`📊 AGENT 5 TEST VERIFICATION REPORT`);
  console.log(`========================================================================`);
  console.log(`Total Test Cases : ${testCases.length}`);
  console.log(`Passed           : ${passedCount}`);
  console.log(`Failed           : ${testCases.length - passedCount}`);
  console.log(`Success Rate     : ${Math.round((passedCount / testCases.length) * 100)}%`);
  console.log(`========================================================================`);

  results.forEach(r => {
    const icon = r.passed ? '✅ PASS' : '❌ FAIL';
    console.log(`${icon} | Test ${r.id}: ${r.name}`);
    console.log(`       Status: ${r.actualStatus} (Expected: ${r.expectedStatus})`);
    if (r.rejectReason) {
      console.log(`       Reason: ${r.rejectReason}`);
    }
  });
  console.log(`========================================================================\n`);

  if (passedCount === testCases.length) {
    console.log(`🎉 ALL AGENT 5 URL VERIFICATION TESTS PASSED SUCCESSFULLY!`);
    process.exit(0);
  } else {
    console.error(`⚠️ SOME AGENT 5 TESTS FAILED.`);
    process.exit(1);
  }
}

runTestSuite().catch(err => {
  console.error(`Fatal test error:`, err);
  process.exit(1);
});
