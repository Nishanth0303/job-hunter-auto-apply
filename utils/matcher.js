/**
 * Candidate Matching, Scoring, and Resume Mapping Engine
 * 
 * Candidate: Nishanth R (5 Years Experience)
 * Primary Skills: PHP, PHP 8, Laravel, Laravel 10, CodeIgniter, CodeIgniter 3, CodeIgniter 4,
 *                 MySQL, REST API, Payment Gateway, ERP, CRM, React.js
 * Target Locations: Bangalore, Chennai, Coimbatore, Remote (India)
 */

const { isAllowedLocation, classifyTargetCity } = require('./location-filter');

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

  // Hard Mandatory Binary Gate: Reject anything outside Coimbatore, Chennai, or Bengaluru
  if (!isAllowedLocation(rawLocation) || !targetCity) {
    return {
      eligible: false,
      locationRejected: true,
      score: 0,
      matchScore: 0,
      match_score: 0,
      matchTier: 'Disqualified (Location Mismatch)',
      matchedSkills: [],
      unmatchedSkills: [],
      matchedResume: null,
      portfolioUrl: null,
      fitReason: `LOCATION_MISMATCH: "${rawLocation}" is outside Coimbatore, Chennai, or Bengaluru.`,
      coverNote: ''
    };
  }

  const title = (job.title || job.job_title || '').toLowerCase();
  const desc = (job.description || '').toLowerCase();
  const exp = (job.experience || '').toLowerCase();
  const jobSkills = Array.isArray(job.skills) ? job.skills : [];

  let score = 0;
  const matchedSkills = [];
  const unmatchedSkills = [];

  // 1. Core Framework Overlap (up to 50 pts)
  const skillKeywords = [
    { key: 'Laravel', weight: 15, match: /laravel(\s*10)?/i },
    { key: 'PHP', weight: 15, match: /php(\s*8)?/i },
    { key: 'CodeIgniter', weight: 12, match: /codeigniter(\s*[34])?/i },
    { key: 'MySQL', weight: 10, match: /mysql|database|sql/i },
    { key: 'REST API', weight: 8, match: /rest(\s*ful)?\s*api|api\s*dev/i },
    { key: 'Payment Gateway', weight: 8, match: /payment\s*gateway|stripe|razorpay/i },
    { key: 'ERP', weight: 8, match: /erp|enterprise\s*resource/i },
    { key: 'CRM', weight: 6, match: /crm|customer\s*relationship/i },
    { key: 'React.js', weight: 8, match: /react(\.js)?/i }
  ];

  let skillPoints = 0;
  const fullText = `${title} ${desc} ${jobSkills.join(' ')}`;

  for (const item of skillKeywords) {
    if (item.match.test(fullText)) {
      skillPoints += item.weight;
      matchedSkills.push(item.key);
    } else {
      unmatchedSkills.push(item.key);
    }
  }

  // Scale skill score to max 50
  score += Math.min(50, skillPoints);

  // 2. Experience Fit (up to 30 pts)
  // Nishanth has 5 years experience, target: 4–6 years fit
  if (/4\s*[-–to]\s*6\s*y/i.test(exp) || /5\s*y/i.test(exp) || /4\s*[-–to]\s*6/i.test(fullText)) {
    score += 30; // Exact sweet spot
  } else if (/3\s*[-–to]\s*[56]\s*y/i.test(exp) || /5\s*\+\s*y/i.test(exp) || /4\s*[-–to]\s*7\s*y/i.test(exp)) {
    score += 26;
  } else if (/senior|lead/i.test(title)) {
    score += 24;
  } else {
    score += 20;
  }

  // 3. Location Fit (up to 20 pts — strictly Coimbatore, Chennai, or Bengaluru verified)
  if (targetCity === 'Coimbatore') {
    score += 20;
  } else if (targetCity === 'Chennai' || targetCity === 'Bengaluru') {
    score += 19;
  }

  // Clamp score between 65 and 99 for qualified roles
  score = Math.min(99, Math.max(65, score));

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
  resolveResumeMapping,
  scoreJob
};
