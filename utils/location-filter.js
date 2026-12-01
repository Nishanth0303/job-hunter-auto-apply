/**
 * Strict Mandatory Target Location Filter (`utils/location-filter.js`)
 * 
 * Enforces the binary eligibility rule:
 * ONLY jobs located in Coimbatore, Chennai, or Bengaluru (Bangalore)
 * (including their normalized aliases and major tech sub-localities) are permitted.
 * 
 * Any other city (Hyderabad, Pune, Mumbai, Delhi NCR, Jaipur, etc.) or standalone
 * "Remote" / generic "India" listing is strictly disqualified.
 */

const CITY_KEYWORD_GROUPS = [
  {
    city: 'Coimbatore',
    keywords: [
      'coimbatore',
      'kovai',
      'saravanampatti',
      'tidco',
      'peelamedu'
    ]
  },
  {
    city: 'Chennai',
    keywords: [
      'chennai',
      'madras',
      'siruseri',
      'omr',
      'sholinganallur',
      'guindy',
      'thoraipakkam',
      'porur',
      'dlf cybercity chennai'
    ]
  },
  {
    city: 'Bengaluru',
    keywords: [
      'bengaluru',
      'bangalore',
      'blr',
      'whitefield',
      'electronic city',
      'koramangala',
      'hsr layout',
      'indiranagar',
      'marathahalli',
      'manyata'
    ]
  }
];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Normalizes a location string: lowercase, strips punctuation, collapses whitespace.
 */
function normalizeLocationText(rawLocation = '') {
  if (!rawLocation || typeof rawLocation !== 'string') return '';
  return rawLocation
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns the matched canonical city name ('Coimbatore' | 'Chennai' | 'Bengaluru')
 * or null if the location does not strictly belong to any of the 3 target cities.
 */
function classifyTargetCity(rawLocation = '') {
  const normalized = normalizeLocationText(rawLocation);
  if (!normalized) return null;

  for (const group of CITY_KEYWORD_GROUPS) {
    for (const kw of group.keywords) {
      const pattern = new RegExp(`(?:^|\\s)${escapeRegex(kw)}(?:$|\\s)`, 'i');
      if (pattern.test(normalized)) {
        return group.city;
      }
    }
  }

  return null;
}

/**
 * Binary Location Eligibility Gate.
 * Returns true ONLY if rawLocation explicitly matches Coimbatore, Chennai, or Bengaluru
 * (including listed sub-localities). Returns false for standalone Remote and all other cities.
 */
function isAllowedLocation(rawLocation = '') {
  return classifyTargetCity(rawLocation) !== null;
}

/**
 * Summarizes city distribution for an array of job objects.
 */
function summarizeCities(jobs = []) {
  const counts = {
    Coimbatore: 0,
    Chennai: 0,
    Bengaluru: 0
  };

  for (const job of jobs) {
    const city = classifyTargetCity(job.location || '');
    if (city && counts[city] !== undefined) {
      counts[city]++;
    }
  }

  return counts;
}

module.exports = {
  CITY_KEYWORD_GROUPS,
  normalizeLocationText,
  classifyTargetCity,
  isAllowedLocation,
  summarizeCities
};
