const fs = require('fs');

function updateAppJs(filePath) {
  if (!fs.existsSync(filePath)) return;
  let code = fs.readFileSync(filePath, 'utf8');

  // Normalize CRLF to LF for reliable replacements, then restore CRLF if needed
  const hadCRLF = code.includes('\r\n');
  code = code.replace(/\r\n/g, '\n');

  // 1. Table rendering badge & link
  const oldTablePattern = "const rankClass = job.rank <= 3 ? 'rank-top3' : 'rank-normal';";
  const newTableSnippet = `const rankClass = job.rank <= 3 ? 'rank-top3' : 'rank-normal';

    const isVerifiedDirect = job.url_verification_status === 'VERIFIED_DIRECT_URL';
    const isAccessBlocked = job.url_verification_status === 'ACCESS_BLOCKED';
    const isRedirect = job.url_verification_status === 'VERIFIED_REDIRECT';

    let verificationBadgeHtml = '';
    if (isVerifiedDirect) {
      verificationBadgeHtml = \`
        <span class="badge bg-success-subtle text-success border border-success-subtle py-0 px-1" style="font-size:0.65rem;" title="Agent 5: Verified Direct URL (200 OK confirmed vacancy)">
          <i class="bi bi-shield-check me-1"></i>Verified Direct
        </span>\`;
    } else if (isAccessBlocked) {
      verificationBadgeHtml = \`
        <span class="badge bg-warning-subtle text-warning border border-warning-subtle py-0 px-1" style="font-size:0.65rem;" title="Agent 5: Unverified (Portal Bot Block - Safe search fallback enabled)">
          <i class="bi bi-shield-exclamation me-1"></i>Unverified (Portal Bot Block)
        </span>\`;
    } else if (isRedirect) {
      verificationBadgeHtml = \`
        <span class="badge bg-info-subtle text-info border border-info-subtle py-0 px-1" style="font-size:0.65rem;" title="Agent 5: Verified Redirect">
          <i class="bi bi-box-arrow-up-right me-1"></i>Verified Redirect
        </span>\`;
    } else {
      verificationBadgeHtml = \`
        <span class="badge bg-secondary-subtle text-secondary border border-secondary-subtle py-0 px-1" style="font-size:0.65rem;" title="Agent 5: Verified Direct URL">
          <i class="bi bi-shield-check me-1"></i>Verified Direct
        </span>\`;
    }

    const jobLinkUrl = (isAccessBlocked && job.fallbackSearchUrl) 
      ? job.fallbackSearchUrl 
      : (job.verifiedUrl || job.direct_job_post_url || job.job_detail_url || job.applyUrl);`;

  if (code.includes(oldTablePattern)) {
    code = code.replace(oldTablePattern, newTableSnippet);
  }

  // Replace link and badge in table row
  const oldRowLink = `<a href="\${job.direct_job_post_url || job.job_detail_url || job.applyUrl}" target="_blank" class="text-dark text-decoration-none hover-primary" title="Agent 5: Open Verified Direct Vacancy">\${escapeHtml(job.title || job.job_title)}</a>
            <span class="badge bg-success-subtle text-success border border-success-subtle py-0 px-1" style="font-size:0.65rem;" title="Agent 5: Verified Direct URL (Zero search pages)">
              <i class="bi bi-shield-check me-1"></i>Verified Direct
            </span>`;

  const newRowLink = `<a href="\${jobLinkUrl}" target="_blank" class="text-dark text-decoration-none hover-primary" title="\${isAccessBlocked ? 'Open Safe Portal Search Fallback' : 'Agent 5: Open Verified Direct Vacancy'}">\${escapeHtml(job.title || job.job_title)}</a>
            \${verificationBadgeHtml}`;

  if (code.includes(oldRowLink)) {
    code = code.replace(oldRowLink, newRowLink);
  }

  // 2. Update modal Agent 5 badge logic
  const oldModalBadgeLogic = `    if (status === 'VERIFIED_DIRECT_URL') {
      agent5Badge.className = 'badge bg-success';
      agent5Badge.innerHTML = '<i class="bi bi-shield-check me-1"></i>VERIFIED_DIRECT_URL';
      if (agent5Title) agent5Title.innerText = 'Agent 5 Verified Direct Vacancy';
    } else if (status === 'VERIFIED_REDIRECT') {`;

  const newModalBadgeLogic = `    if (status === 'VERIFIED_DIRECT_URL') {
      agent5Badge.className = 'badge bg-success';
      agent5Badge.innerHTML = '<i class="bi bi-shield-check me-1"></i>VERIFIED_DIRECT_URL';
      if (agent5Title) agent5Title.innerText = 'Agent 5 Verified Direct Vacancy';
    } else if (status === 'ACCESS_BLOCKED') {
      agent5Badge.className = 'badge bg-warning text-dark';
      agent5Badge.innerHTML = '<i class="bi bi-shield-exclamation me-1"></i>Unverified (Portal Bot Block)';
      if (agent5Title) agent5Title.innerText = 'Unverified (Portal Bot Block - Safe Search Fallback)';
    } else if (status === 'VERIFIED_REDIRECT') {`;

  if (code.includes(oldModalBadgeLogic)) {
    code = code.replace(oldModalBadgeLogic, newModalBadgeLogic);
  }

  // 3. Update modal footer links:
  // Show [ Open Verified Job Post ] only when status === 'VERIFIED_DIRECT_URL'
  // Show [ Search Exact Role on <Portal> ] when status === 'ACCESS_BLOCKED'
  const oldModalLinks = `  // Exact Direct Job Post URL
  const directPostUrl = job.direct_job_post_url || job.applyUrl;
  const externalLink = document.getElementById('modalJobLink');
  if (directPostUrl && directPostUrl !== '#') {
    externalLink.href = directPostUrl;
    externalLink.style.display = 'inline-flex';
  } else {
    externalLink.style.display = 'none';
  }`;

  const newModalLinks = `  // Exact Direct Job Post URL & Fallback Search Logic
  const externalLink = document.getElementById('modalJobLink');
  const fallbackUrl = job.fallbackSearchUrl;
  const verifiedUrl = (job.url_verification_status === 'VERIFIED_DIRECT_URL' || job.url_verification_status === 'VERIFIED_REDIRECT')
    ? (job.verifiedUrl || job.direct_job_post_url || job.applyUrl)
    : null;

  if (externalLink) {
    if (job.url_verification_status === 'VERIFIED_DIRECT_URL') {
      externalLink.href = verifiedUrl || job.applyUrl;
      externalLink.className = 'btn btn-outline-success';
      externalLink.innerHTML = '<i class="bi bi-patch-check me-1"></i>Open Verified Job Post';
      externalLink.style.display = 'inline-flex';
    } else if (job.url_verification_status === 'ACCESS_BLOCKED' && fallbackUrl) {
      externalLink.href = fallbackUrl;
      externalLink.className = 'btn btn-outline-warning text-dark';
      externalLink.innerHTML = \`<i class="bi bi-search me-1"></i>Search Exact Role on \${escapeHtml(job.source || 'Portal')}\`;
      externalLink.style.display = 'inline-flex';
    } else if (verifiedUrl) {
      externalLink.href = verifiedUrl;
      externalLink.className = 'btn btn-outline-primary';
      externalLink.innerHTML = '<i class="bi bi-link-45deg me-1"></i>Exact Job Post Page';
      externalLink.style.display = 'inline-flex';
    } else {
      externalLink.style.display = 'none';
    }
  }`;

  if (code.includes(oldModalLinks)) {
    code = code.replace(oldModalLinks, newModalLinks);
  }

  // 4. Update startPortalApply to use fallbackSearchUrl when ACCESS_BLOCKED
  const oldApplyUrlTarget = `const targetApplyUrl = job.verifiedUrl || job.official_application_url || job.direct_job_post_url || job.applyUrl;`;
  const newApplyUrlTarget = `const targetApplyUrl = (job.url_verification_status === 'ACCESS_BLOCKED' && job.fallbackSearchUrl)
    ? job.fallbackSearchUrl
    : (job.verifiedUrl || job.official_application_url || job.direct_job_post_url || job.applyUrl);`;

  if (code.includes(oldApplyUrlTarget)) {
    code = code.replace(oldApplyUrlTarget, newApplyUrlTarget);
  }

  if (hadCRLF) {
    code = code.replace(/\n/g, '\r\n');
  }

  fs.writeFileSync(filePath, code, 'utf8');
  console.log('Successfully updated:', filePath);
}

['public/js/app.js', 'js/app.js'].forEach(updateAppJs);
