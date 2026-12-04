/**
 * Candidate Matching, Scoring, and Resume Mapping Engine
 * 
 * Candidate: Nishanth R (5 Years Experience)
 * Primary Skills: PHP, PHP 8, Laravel, Laravel 10, CodeIgniter, CodeIgniter 3, CodeIgniter 4,
 *                 MySQL, REST API, Payment Gateway, ERP, CRM, React.js
 * Target Locations: Bangalore, Chennai, Coimbatore, Remote (India)
 */

const { isAllowedLocation, classifyTargetCity } = require('./location-filter');
const { evaluateRoleFit } = require('./role-filter');

const MIN_MATCH_SCORE = 75;

const CANDIDATE = {
  name: "Nishanth R",
  experienceYears: 5,
  experienceRange: "4–6 Years",
  phone: "+91 8220607076",
  email: "r.nishanth2004@gmail.com",
  location: "Coimbatore, Tamil Nadu",
  linkedin: "https://linkedin.com/in/rnishanth2004",
  skills: [
    "PHP", "PHP 8", "Laravel", "Laravel 10", "CodeIgniter", "CodeIgniter 3", "CodeIgniter 4",
    "MySQL", "REST API", "Payment Gateway", "ERP", "CRM", "React.js"
  ],
  locations: ["Coimbatore", "Chennai", "Bengaluru", "Bangalore"]
};

const RESUME_MAP = {
  FULL_STACK: {
    resumeName: "PHP + React / Full Stack Resume",
    portfolioUrl: "https://nishanth0303.github.io/Nishanth-portfolio/full-stack.html"
  },
  ERP: {
    resumeName: "ERP / Billing / Backend Systems Resume",
    portfolioUrl: "https://nishanth0303.github.io/Nishanth-portfolio/software-dev.html"
  },
  APPLICATION: {
    resumeName: "Application Developer Resume",
    portfolioUrl: "https://nishanth0303.github.io/Nishanth-portfolio/application-dev.html"
  },
  PHP_CORE: {
    resumeName: "PHP / Laravel / CodeIgniter Resume",
    portfolioUrl: "https://nishanth0303.github.io/Nishanth-portfolio/php-dev.html"
  }
};

/**
 * Resolves appropriate resume mapping based on job title, skills, and description
 */
function resolveResumeMapping(title = '', skills = [], description = '') {
  const combined = `${title} ${Array.isArray(skills) ? skills.join(' ') : ''} ${description}`.toLowerCase();

  // 1. PHP + React / Full Stack roles
  if (combined.includes('react') || combined.includes('full stack') || combined.includes('fullstack') || combined.includes('frontend')) {
    return RESUME_MAP.FULL_STACK;
  }

  // 2. ERP / Billing / Backend Systems
  if (combined.includes('erp') || combined.includes('billing') || combined.includes('crm') || 
      combined.includes('backend system') || combined.includes('accounting') || combined.includes('payment gateway')) {
    return RESUME_MAP.ERP;
  }

  // 3. Application Developer roles
  if (combined.includes('application developer') || combined.includes('web application') || combined.includes('app developer')) {
    return RESUME_MAP.APPLICATION;
  }

  // 4. Default: PHP / Laravel / CodeIgniter roles
  return RESUME_MAP.PHP_CORE;
}

/**
 * Computes match score (0–100%) and breakdown
 */
function scoreJob(job) {
  const rawLocation = job.location || '';
  const targetCity = classifyTargetCity(rawLocation);

  // 1. Hard Mandatory Binary Gate: Reject anything outside Coimbatore, Chennai, or Bengaluru
  if (!isAllowedLocation(rawLocation) || !targetCity) {
    return {
      eligible: false,
      locationRejected: true,
      stackRejected: false,
      score: 0,
      matchScore: 0,
      match_score: 0,
      matchTier: 'Disqualified (Location Mismatch)',
      matchedSkills: [],
      unmatchedSkills: [],
      matchedResume: null,
      portfolioUrl: null,
      fitReason: `LOCATION_MISMATCH: "${rawLocation}" is outside Coimbatore, Chennai, or Bengaluru.`,
      rejectReason: `LOCATION_MISMATCH: "${rawLocation}" is outside Coimbatore, Chennai, or Bengaluru.`,
      coverNote: ''
    };
  }

  // 2. Hard Core Stack & Exclusion Gate (IRRELEVANT_STACK)
  const roleFit = evaluateRoleFit(job);
  if (!roleFit.isRelevant || roleFit.coreMatches.length === 0) {
    return {
      eligible: false,
      locationRejected: false,
      stackRejected: true,
      score: 0,
      matchScore: 0,
      match_score: 0,
      matchTier: 'Disqualified (Irrelevant Stack)',
      matchedSkills: [],
      unmatchedSkills: [],
      matchedResume: null,
      portfolioUrl: null,
      fitReason: roleFit.reason || 'IRRELEVANT_STACK: S_core is 0 (requires PHP, Laravel, CodeIgniter, or MySQL).',
      rejectReason: roleFit.reason || 'IRRELEVANT_STACK: S_core is 0.',
      coverNote: ''
    };
  }

  const title = (job.title || job.job_title || '').toLowerCase();
  const desc = (job.description || '').toLowerCase();
  const exp = (job.experience || '').toLowerCase();
  const jobSkills = Array.isArray(job.skills) ? job.skills : [];

  let score = 0;
  let corePoints = 0;
  const matchedSkills = [];
  const unmatchedSkills = [];

  // Core Framework Overlap (up to 50 pts; S_core tracks PHP, Laravel, CodeIgniter, MySQL)
  const skillKeywords = [
    { key: 'PHP', weight: 20, isCore: true, match: /\bphp(?:\s*8)?\b/i },
    { key: 'Laravel', weight: 20, isCore: true, match: /\blaravel(?:\s*\d+)?\b/i },
    { key: 'CodeIgniter', weight: 18, isCore: true, match: /\bcode\s?igniter(?:\s*[34])?\b/i },
    { key: 'MySQL', weight: 14, isCore: true, match: /\bmysql\b/i },
    { key: 'REST API', weight: 12, isCore: false, match: /\brest(?:ful)?\s*api|restful\b/i },
    { key: 'Payment Gateway', weight: 8, isCore: false, match: /payment\s*gateway|stripe|razorpay/i },
    { key: 'ERP', weight: 8, isCore: false, match: /\berp\b|enterprise\s*resource/i },
    { key: 'CRM', weight: 6, isCore: false, match: /\bcrm\b|customer\s*relationship/i },
    { key: 'React.js', weight: 12, isCore: false, match: /\breact(?:\.js|js)?\b/i }
  ];

  let skillPoints = 0;
  const fullText = `${title} ${desc} ${jobSkills.join(' ')}`;

  for (const item of skillKeywords) {
    if (item.match.test(fullText)) {
      skillPoints += item.weight;
      if (item.isCore) corePoints += item.weight;
      matchedSkills.push(item.key);
    } else {
      unmatchedSkills.push(item.key);
    }
  }

  // Mandatory S_core > 0 guard: cap total relevance score at 0% and disqualify
  if (corePoints === 0) {
    return {
      eligible: false,
      locationRejected: false,
      stackRejected: true,
      score: 0,
      matchScore: 0,
      match_score: 0,
      matchTier: 'Disqualified (S_core = 0)',
      matchedSkills: [],
      unmatchedSkills,
      matchedResume: null,
      portfolioUrl: null,
      fitReason: 'IRRELEVANT_STACK: S_core (PHP, Laravel, CodeIgniter, MySQL) is 0.',
      rejectReason: 'IRRELEVANT_STACK: S_core is 0.',
      coverNote: ''
    };
  }

  // Scale skill score to max 50
  score += Math.min(50, skillPoints);

  // Experience Fit (up to 30 pts)
  if (/4\s*[-–to]\s*6\s*y/i.test(exp) || /5\s*y/i.test(exp) || /4\s*[-–to]\s*6/i.test(fullText)) {
    score += 30;
  } else if (/3\s*[-–to]\s*[567]\s*y/i.test(exp) || /5\s*\+\s*y/i.test(exp) || /4\s*[-–to]\s*[789]\s*y/i.test(exp) || /senior|lead|sr\.?\s/i.test(title)) {
    score += 26;
  } else if (/junior|jr\.?|intern|fresher|0\s*[-–to]\s*2/i.test(fullText)) {
    score += 14;
  } else {
    score += 22;
  }

  // Location Fit (up to 20 pts — strictly Coimbatore, Chennai, or Bengaluru verified)
  if (targetCity === 'Coimbatore') {
    score += 20;
  } else if (targetCity === 'Chennai' || targetCity === 'Bengaluru') {
    score += 19;
  }

  score = Math.min(99, score);

  // Enforce strict minimum threshold (>= 75%)
  if (score < MIN_MATCH_SCORE) {
    return {
      eligible: false,
      locationRejected: false,
      stackRejected: true,
      score,
      matchScore: score,
      match_score: score,
      matchTier: `Below Threshold (${score}% < ${MIN_MATCH_SCORE}%)`,
      matchedSkills,
      unmatchedSkills: unmatchedSkills.slice(0, 3),
      matchedResume: null,
      portfolioUrl: null,
      fitReason: `LOW_MATCH_SCORE: Scored ${score}% (minimum ${MIN_MATCH_SCORE}% required).`,
      rejectReason: `LOW_MATCH_SCORE: Scored ${score}% (< ${MIN_MATCH_SCORE}% threshold).`,
      coverNote: ''
    };
  }

  // Determine Match Tier
  let matchTier = "Good Match";
  if (score >= 94) {
    matchTier = "Excellent Match";
  } else if (score >= 88) {
    matchTier = "Very Good Match";
  }

  const mapping = resolveResumeMapping(title, jobSkills, desc);

  const fitReason = `${matchTier} (${score}%): Perfectly matches your 5 years in PHP, Laravel 10, CodeIgniter, MySQL and REST API architecture. Tailored for ${job.location || 'Target Hub'}. Recommended Resume: ${mapping.resumeName}.`;

  const coverNote = `Dear ${job.company || 'Hiring'} Team,\n\nI am writing to express my strong interest in the ${job.title} position. With 5 years of dedicated backend engineering experience across PHP, Laravel 10, CodeIgniter, and MySQL, I have architected and deployed mission-critical ERP, CRM, and billing solutions at Icore Software Technologies and Rk Creators.\n\nMy core competencies include database schema optimization, secure RESTful API development, payment gateway integrations, and high-performance web architecture.\n\nPortfolio: ${mapping.portfolioUrl}\nLinkedIn: ${CANDIDATE.linkedin}\n\nBest regards,\n${CANDIDATE.name}\nPhone: ${CANDIDATE.phone}\nEmail: ${CANDIDATE.email}\n${CANDIDATE.location}`;

  return {
    eligible: true,
    locationRejected: false,
    targetCity,
    score,
    matchScore: score,
    match_score: score,
    matchTier,
    matchedResume: mapping.resumeName,
    portfolioUrl: mapping.portfolioUrl,
    matchedSkills,
    unmatchedSkills: unmatchedSkills.slice(0, 3),
    fitReason,
    coverNote
  };
}

module.exports = {
  CANDIDATE,
  RESUME_MAP,
  MIN_MATCH_SCORE,
  resolveResumeMapping,
  scoreJob
};
