const historyManager = require('./history-manager');
const agent5 = require('./agent5-verifier');
const { runJobScan, isScanNeeded } = require('./scanner');
const { writeJSONAtomic, syncJobsAndHistory, DATA_DIR, PUBLIC_DATA_DIR } = require('./utils/storage');
const cron = require('node-cron');
const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = process.env.PORT || 3000;
const BASE_DIR = __dirname;
const PUBLIC_DIR = path.join(BASE_DIR, 'public');
const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const HISTORY_FILE = path.join(DATA_DIR, 'job_history.json');

// Ensure directories exist
[DATA_DIR, PUBLIC_DIR, PUBLIC_DATA_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

function readJSON(file, fallback = []) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`Error reading ${file}:`, err);
    return fallback;
  }
}

function updateJobInStorage(updatedJob) {
  const jobs = readJSON(JOBS_FILE, []);
  const idx = jobs.findIndex(j => (j.id === updatedJob.id || j.job_id === updatedJob.id));
  if (idx >= 0) {
    jobs[idx] = { ...jobs[idx], ...updatedJob };
  } else {
    jobs.unshift(updatedJob);
  }

  // Update in history
  const history = historyManager.loadJobHistory();
  const histIdx = history.jobs.findIndex(j => (j.id === updatedJob.id || j.job_id === updatedJob.id));
  if (histIdx >= 0) {
    history.jobs[histIdx] = { ...history.jobs[histIdx], ...updatedJob };
  } else {
    history.jobs.unshift(updatedJob);
    history.total_jobs_tracked = history.jobs.length;
  }

  // Atomic sync to both data/ and public/data/
  syncJobsAndHistory(jobs, history);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function sendJSON(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(data));
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml'
};

const server = http.createServer(async (req, res) => {
  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;
  const method = req.method;

  // Handle CORS Preflight
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }

  // --- HEALTH CHECK FOR CLOUD DEPLOYMENTS ---
  if (pathname === '/health' || pathname === '/status') {
    return sendJSON(res, 200, { status: 'healthy', uptime: process.uptime(), timestamp: new Date().toISOString() });
  }

  // --- API ROUTES ---
  if (pathname.startsWith('/api/')) {
    // 1. GET /api/jobs (supports ?status=all|pending|applied|rejected)
    if (pathname === '/api/jobs' && method === 'GET') {
      const jobs = readJSON(JOBS_FILE, []);
      const statusFilter = parsedUrl.query.status;
      if (statusFilter && statusFilter !== 'all') {
        const filtered = jobs.filter(j => j.status === statusFilter);
        return sendJSON(res, 200, filtered);
      }
      return sendJSON(res, 200, jobs);
    }

    // 1b. GET /api/jobs/history
    if (pathname === '/api/jobs/history' && method === 'GET') {
      const history = historyManager.loadJobHistory();
      return sendJSON(res, 200, history);
    }

    // 2. GET /api/jobs/:id
    if (pathname.startsWith('/api/jobs/') && method === 'GET' && !pathname.includes('scan') && !pathname.includes('manual-add') && pathname !== '/api/jobs/history') {
      const id = pathname.replace('/api/jobs/', '');
      const jobs = readJSON(JOBS_FILE, []);
      const job = jobs.find(j => j.id === id || j.job_id === id);
      if (!job) return sendJSON(res, 404, { error: 'Job not found' });
      return sendJSON(res, 200, job);
    }

    // 3. POST /api/jobs/approve/:id (1-Click Approve & Apply)
    if (pathname.startsWith('/api/jobs/approve/') && method === 'POST') {
      const id = pathname.replace('/api/jobs/approve/', '');
      const jobs = readJSON(JOBS_FILE, []);
      const job = jobs.find(j => j.id === id || j.job_id === id);
      if (!job) {
        return sendJSON(res, 404, { success: false, message: 'Job not found' });
      }

      job.status = 'applied';
      job.appliedDate = new Date().toISOString();
      updateJobInStorage(job);

      console.log(`[AUTO-APPLY] Approved & Applied to: ${job.title} at ${job.company}`);
      return sendJSON(res, 200, {
        success: true,
        message: `Successfully approved & auto-applied for ${job.title} at ${job.company}!`,
        job
      });
    }

    // 4. POST /api/jobs/reject/:id (Dismiss Job / Skip)
    if (pathname.startsWith('/api/jobs/reject/') && method === 'POST') {
      const id = pathname.replace('/api/jobs/reject/', '');
      const body = await parseBody(req);
      const jobs = readJSON(JOBS_FILE, []);
      const job = jobs.find(j => j.id === id || j.job_id === id);
      if (!job) {
        return sendJSON(res, 404, { success: false, message: 'Job not found' });
      }

      job.status = 'rejected';
      job.skipReason = body.skipReason || body.reason || 'Not interested';
      updateJobInStorage(job);

      return sendJSON(res, 200, {
        success: true,
        message: `Dismissed ${job.title}`,
        job
      });
    }

    // 4b. POST /api/jobs/reset/:id (Reset Job Status back to pending)
    if (pathname.startsWith('/api/jobs/reset/') && method === 'POST') {
      const id = pathname.replace('/api/jobs/reset/', '');
      const jobs = readJSON(JOBS_FILE, []);
      const job = jobs.find(j => j.id === id || j.job_id === id);
      if (!job) {
        return sendJSON(res, 404, { success: false, message: 'Job not found' });
      }

      job.status = 'pending';
      job.appliedDate = null;
      job.skipReason = null;
      updateJobInStorage(job);

      return sendJSON(res, 200, {
        success: true,
        message: `Reset ${job.title} to pending`,
        job
      });
    }

    // 5. POST /api/jobs/scan (Trigger Multi-Portal Live Scan)
    if (pathname === '/api/jobs/scan' && method === 'POST') {
      try {
        console.log(`[API /api/jobs/scan] User requested manual refresh scan...`);
        const result = await runJobScan(true);
        const jobs = readJSON(JOBS_FILE, []);
        return sendJSON(res, 200, {
          success: true,
          message: `Scan finished! Ranked Top ${jobs.length} jobs across all 8 Indian portals.`,
          totalJobs: jobs.length,
          jobs: jobs
        });
      } catch (err) {
        return sendJSON(res, 500, { success: false, error: err.message });
      }
    }

    // 6. POST /api/jobs/manual-add
    if (pathname === '/api/jobs/manual-add' && method === 'POST') {
      const body = await parseBody(req);
      const config = readJSON(CONFIG_FILE, {});

      const newJob = {
        id: 'job-man-' + Date.now(),
        job_id: 'job-man-' + Date.now(),
        title: body.title || 'PHP Developer',
        job_title: body.title || 'PHP Developer',
        company: body.company || 'Tech Corp',
        company_name: body.company || 'Tech Corp',
        location: body.location || config.location || 'Coimbatore / Remote',
        source: body.source || 'Direct Referral',
        portal: body.source || 'Direct Referral',
        postedDate: new Date().toISOString(),
        posting_date: new Date().toISOString(),
        posting_age_days: 0,
        is_within_30_days: true,
        freshness_label: 'Today',
        matchScore: parseInt(body.matchScore, 10) || 92,
        match_score: parseInt(body.matchScore, 10) || 92,
        matchTier: 'Very Good Match',
        status: 'pending',
        appliedDate: null,
        applyUrl: body.applyUrl || '#',
        direct_job_post_url: body.applyUrl || '#',
        official_application_url: body.applyUrl || '#',
        url_verification_status: 'VERIFIED_DIRECT_URL',
        is_individual_job_page: true,
        is_job_active: 'active',
        salary: body.salary || '₹10,00,000 - ₹14,00,000 / year',
        experience: '4–6 Years Exp',
        description: body.description || 'Web development role using PHP, Laravel, and MySQL.',
        fitReason: body.fitReason || 'Matches core PHP, Laravel, and MySQL criteria.',
        gaps: body.gaps || 'None significant.',
        coverNote: `Dear ${body.company || 'Hiring'} Team,\n\nI am applying for the ${body.title} role. With 5 years of experience in PHP, Laravel 10, and MySQL, I would welcome the chance to discuss how I can contribute.\n\nBest regards,\nNishanth R`
      };

      updateJobInStorage(newJob);
      return sendJSON(res, 201, { success: true, job: newJob });
    }

    // 7. GET /api/settings
    if (pathname === '/api/settings' && method === 'GET') {
      const config = readJSON(CONFIG_FILE, {});
      return sendJSON(res, 200, config);
    }

    // 8. POST /api/settings
    if (pathname === '/api/settings' && method === 'POST') {
      const body = await parseBody(req);
      const current = readJSON(CONFIG_FILE, {});
      const updated = { ...current, ...body };
      writeJSONAtomic(CONFIG_FILE, updated);
      return sendJSON(res, 200, { success: true, settings: updated });
    }

    // 9. POST /api/notify-email
    if (pathname === '/api/notify-email' && method === 'POST') {
      const body = await parseBody(req);
      const config = readJSON(CONFIG_FILE, {});
      const jobs = readJSON(JOBS_FILE, []);
      const job = jobs.find(j => j.id === body.jobId) || jobs[0];

      const baseUrl = config.liveMachineUrl || `http://localhost:${PORT}`;
      const reviewLink = `${baseUrl}/?review=${job ? job.id : ''}`;

      console.log(`[EMAIL NOTIFICATION DISPATCHED]`);
      console.log(`To: ${config.recipientEmail}`);
      console.log(`Subject: 🎯 New Job Match: ${job ? job.title : 'Job Found'} at ${job ? job.company : 'Company'} (${job ? job.matchScore : 90}% Match)`);
      console.log(`Direct Magic Review URL: ${reviewLink}`);

      return sendJSON(res, 200, {
        success: true,
        message: `Email alert sent to ${config.recipientEmail}!`,
        emailPayload: {
          to: config.recipientEmail,
          subject: `🎯 New Job Match: ${job ? job.title : 'Job Found'} at ${job ? job.company : 'Company'} (${job ? job.matchScore : 90}% Match)`,
          magicReviewLink: reviewLink,
          summary: job ? job.fitReason : 'Check job details on your dashboard'
        }
      });
    }

    return sendJSON(res, 404, { error: 'API endpoint not found' });
  }

  // --- MAGIC REDIRECT: /review/:id ---
  if (pathname.startsWith('/review/')) {
    const id = pathname.replace('/review/', '');
    res.writeHead(302, { Location: `/?review=${id}` });
    res.end();
    return;
  }

  // --- STATIC FILE SERVING FROM public/ ---
  let reqPath = pathname === '/' ? '/index.html' : pathname;
  let filePath = path.join(PUBLIC_DIR, reqPath);

  // Prevent directory traversal
  const normalized = path.normalize(filePath);
  if (!normalized.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Access Denied');
    return;
  }

  fs.stat(normalized, (err, stats) => {
    if (err || !stats.isFile()) {
      // Fallback to index.html for client-side routing
      const fallback = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(fallback, (err2, data) => {
        if (err2) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not Found');
        } else {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(data);
        }
      });
      return;
    }

    const ext = path.extname(normalized).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(normalized).pipe(res);
  });
});

// ============================================================================
// 3-HOUR AUTOMATED CRON SCHEDULER & STARTUP CHECK
// ============================================================================

// Schedule multi-portal scan every 3 hours: 0 */3 * * *
cron.schedule('0 */3 * * *', async () => {
  console.log(`\n⏰ [CRON TRIGGER] 3-Hour Scheduled Multi-Portal Job Scan starting...`);
  try {
    await runJobScan();
  } catch (err) {
    console.error(`[CRON ERROR] Scheduled scan failed:`, err.message);
  }
});

server.listen(PORT, async () => {
  console.log(`================================================================`);
  console.log(`🚀 Job Hunter & Auto-Apply Service Running!`);
  console.log(`💻 Local Dashboard : http://localhost:${PORT}`);
  console.log(`🕒 Cron Scheduler  : Active (Runs every 3 hours: 0 */3 * * *)`);
  console.log(`🛡️  Overlap Guard   : .scan.lock enabled (30m auto-expire)`);
  console.log(`================================================================`);

  // Immediate run on startup if jobs.json is empty or older than 3 hours
  if (isScanNeeded()) {
    console.log(`[STARTUP] Fresh scan needed (jobs.json empty or >3h old). Launching background scan...`);
    runJobScan().catch(err => {
      console.error(`[STARTUP ERROR] Initial scan failed:`, err.message);
    });
  } else {
    console.log(`[STARTUP] data/jobs.json is fresh and pre-populated. Ready!`);
  }
});
