/**
 * Strict Core Stack & Role Filter (`utils/role-filter.js`)
 * 
 * Enforces:
 * 1. Mandatory Core Skill Keywords (at least 1 required across title, skills, or description):
 *    php, laravel, codeigniter, mysql, lamp, rest api, restful
 * 2. Core Stack Score (S_core) keywords:
 *    php, laravel, codeigniter, mysql
 * 3. Generic-Title Rule:
 *    Generic titles (Backend Developer, Full Stack Developer, Software Engineer,
 *    Application Developer, Web Developer) require an explicit core match from:
 *    php, laravel, codeigniter, or mysql.
 * 4. Hard Negative Exclusions (IRRELEVANT_STACK):
 *    Rejects .NET, C#, Java (not JavaScript), Spring Boot, Python, Django, Flask,
 *    Golang, Rust, Ruby, Rails, WordPress, Magento, Drupal, Shopify, CakePHP, Symfony,
 *    iOS, Android, Flutter, Data Scientist, DevOps, QA, Tester, Staff Engineer,
 *    Principal Engineer, Architect.
 *    (CMS/other PHP frameworks like WordPress/Magento/CakePHP/Symfony are only
 *    allowed if the title explicitly asks for Laravel or CodeIgniter.)
 */

// Core stack S_core keywords
const CORE_STACK_KEYWORDS = [
  { name: 'PHP', pattern: /\bphp(?:\s*8)?\b/i },
  { name: 'Laravel', pattern: /\blaravel(?:\s*\d+)?\b/i },
  { name: 'CodeIgniter', pattern: /\bcode\s?igniter(?:\s*[34])?\b/i },
  { name: 'MySQL', pattern: /\bmysql\b/i }
];

// Extended allowed mandatory keywords
const ALLOWED_MANDATORY_KEYWORDS = [
  ...CORE_STACK_KEYWORDS,
  { name: 'LAMP', pattern: /\blamp\b/i },
  { name: 'REST API', pattern: /\brest\s?api\b/i },
  { name: 'RESTful', pattern: /\brestful\b/i }
];

// Generic titles requiring explicit S_core match (PHP, Laravel, CodeIgniter, MySQL)
const GENERIC_TITLE_REGEX = /\b(?:back[- ]?end\s+(?:developer|engineer)|full[- ]?stack\s+(?:developer|engineer)|software\s+(?:engineer|developer)|application\s+developer|web\s+(?:application\s+)?developer)\b/i;

// Non-PHP / unrelated stack & seniority exclusions
const EXCLUDED_GENERAL_REGEX = /(?:^|[\s(/,|-])(\.net|dotnet|asp\.net|c#|java(?!script)|spring\s?boot|python|django|flask|golang|rust|ruby|rails|ios|android|flutter|data\s?scientist|devops|qa|tester|staff\s?engineer|principal\s?engineer|architect|robotics|embedded|firmware|hardware|mechanical|blockchain|solidity|unity|unreal)(?:$|[\s)/,|-])/i;

// Pure CMS / excluded PHP framework exclusions unless title explicitly asks for Laravel or CodeIgniter
const EXCLUDED_CMS_FRAMEWORK_REGEX = /\b(wordpress|magento|drupal|shopify|cakephp|symfony)\b/i;
const EXPLICIT_LARAVEL_OR_CI_REGEX = /\b(laravel|code\s?igniter)\b/i;

/**
 * Evaluates whether a job strictly matches Nishanth's PHP / Laravel / CodeIgniter / MySQL / React stack.
 * Returns { isRelevant, status, reason, coreMatches, allMatches }
 */
function evaluateRoleFit(job = {}) {
  const title = (job.title || job.job_title || '').trim();
  const skillsStr = Array.isArray(job.skills) ? job.skills.join(' ') : (job.skills || '');
  const desc = (job.description || '').trim();
  const combined = `${title} ${skillsStr} ${desc}`;

  if (!title) {
    return {
      isRelevant: false,
      status: 'IRRELEVANT_STACK',
      reason: 'IRRELEVANT_STACK: Missing job title.',
      coreMatches: [],
      allMatches: []
    };
  }

  // 1. Hard Negative Title Exclusions (Non-PHP stacks & wrong seniority)
  const generalMatch = title.match(EXCLUDED_GENERAL_REGEX);
  if (generalMatch) {
    return {
      isRelevant: false,
      status: 'IRRELEVANT_STACK',
      reason: `IRRELEVANT_STACK: Excluded keyword "${generalMatch[1]}" in title "${title}".`,
      coreMatches: [],
      allMatches: []
    };
  }

  // 2. CMS / Non-Target Framework Rule (skip unless title explicitly requires Laravel or CodeIgniter)
  const cmsMatch = title.match(EXCLUDED_CMS_FRAMEWORK_REGEX);
  if (cmsMatch && !EXPLICIT_LARAVEL_OR_CI_REGEX.test(title)) {
    return {
      isRelevant: false,
      status: 'IRRELEVANT_STACK',
      reason: `IRRELEVANT_STACK: Pure "${cmsMatch[1]}" CMS/framework role without explicit Laravel or CodeIgniter in title "${title}".`,
      coreMatches: [],
      allMatches: []
    };
  }

  // Also reject other unrelated backend titles like Boomi / AEM / Salesforce / SAP / ETL / SharePoint / Golang
  if (/\b(boomi|aem|salesforce|sap|pega|servicenow|sharepoint|mainframe|cobol|mule\s?soft)\b/i.test(title)) {
    return {
      isRelevant: false,
      status: 'IRRELEVANT_STACK',
      reason: `IRRELEVANT_STACK: Non-target enterprise platform in title "${title}".`,
      coreMatches: [],
      allMatches: []
    };
  }

  // 3. Identify Core Stack Matches (PHP, Laravel, CodeIgniter, MySQL)
  const coreMatches = [];
  for (const item of CORE_STACK_KEYWORDS) {
    if (item.pattern.test(combined)) {
      coreMatches.push(item.name);
    }
  }

  // 4. Identify All Mandatory Allowed Matches
  const allMatches = [...coreMatches];
  for (const item of ALLOWED_MANDATORY_KEYWORDS) {
    if (!allMatches.includes(item.name) && item.pattern.test(combined)) {
      allMatches.push(item.name);
    }
  }

  // Must match at least 1 core allowed keyword overall
  if (allMatches.length === 0) {
    return {
      isRelevant: false,
      status: 'IRRELEVANT_STACK',
      reason: `IRRELEVANT_STACK: Missing mandatory core skill keywords (PHP, Laravel, CodeIgniter, MySQL, LAMP, REST API) for "${title}".`,
      coreMatches,
      allMatches
    };
  }

  // 5. Strict S_core Requirement (PHP, Laravel, CodeIgniter, or MySQL must be > 0)
  if (coreMatches.length === 0) {
    return {
      isRelevant: false,
      status: 'IRRELEVANT_STACK',
      reason: `IRRELEVANT_STACK: S_core is 0 (requires PHP, Laravel, CodeIgniter, or MySQL) for "${title}".`,
      coreMatches,
      allMatches
    };
  }

  // 6. Generic-Title Rule: Backend/Full Stack/Software/Application/Web Developer requires explicit S_core in listing
  if (GENERIC_TITLE_REGEX.test(title) && coreMatches.length === 0) {
    return {
      isRelevant: false,
      status: 'IRRELEVANT_STACK',
      reason: `IRRELEVANT_STACK: Generic title "${title}" lacks explicit PHP, Laravel, CodeIgniter, or MySQL requirement.`,
      coreMatches,
      allMatches
    };
  }

  return {
    isRelevant: true,
    status: 'RELEVANT_STACK',
    reason: null,
    coreMatches,
    allMatches
  };
}

function isRelevantRole(job = {}) {
  return evaluateRoleFit(job).isRelevant;
}

module.exports = {
  CORE_STACK_KEYWORDS,
  ALLOWED_MANDATORY_KEYWORDS,
  EXCLUDED_GENERAL_REGEX,
  EXCLUDED_CMS_FRAMEWORK_REGEX,
  evaluateRoleFit,
  isRelevantRole
};
