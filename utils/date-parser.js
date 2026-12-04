/**
 * Robust Date & Freshness Parsing Utilities
 * Supports relative date expressions commonly returned by job boards & portals
 * e.g., "Today", "Just now", "3 days ago", "2 weeks ago", "1 day ago", "Yesterday", "4 hours ago", "1 month ago"
 */

function parseRelativeDate(input, refDate = new Date()) {
  if (!input) return null;
  if (input instanceof Date && !isNaN(input.getTime())) {
    return input;
  }

  const str = String(input).trim();
  const lower = str.toLowerCase();
  const now = new Date(refDate);

  // If already standard ISO or explicit month-name date ("Nov 9, 2026", "2026-11-27")
  if (/^\d{4}-\d{2}-\d{2}/.test(str) || /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.test(str)) {
    const d = new Date(str);
    if (!isNaN(d.getTime())) return d;
  }

  // Common immediate relative terms
  if (/^(today|just now|moments ago|few seconds ago|active today|posted today)$/i.test(lower)) {
    return now;
  }
  if (/^(yesterday|posted yesterday|1 day ago|1d ago)$/i.test(lower)) {
    return new Date(now.getTime() - 24 * 60 * 60 * 1000);
  }

  // Minutes
  let m = lower.match(/(?:posted\s*)?(\d+)\s*(?:minutes?|mins?|m)\b\s*(?:ago)?/i);
  if (m && !lower.includes('month') && !lower.includes('mo')) {
    return new Date(now.getTime() - parseInt(m[1], 10) * 60 * 1000);
  }

  // Hours
  m = lower.match(/(?:posted\s*)?(\d+)\s*(?:hours?|hrs?|h)\b\s*(?:ago)?/i);
  if (m) {
    return new Date(now.getTime() - parseInt(m[1], 10) * 60 * 60 * 1000);
  }

  // Days (handles "3 days ago", "5d ago", "30+ days ago", "posted 4 days ago")
  m = lower.match(/(?:posted\s*)?(\d+)\+?\s*(?:days?|d)\b\s*(?:ago)?/i);
  if (m) {
    return new Date(now.getTime() - parseInt(m[1], 10) * 24 * 60 * 60 * 1000);
  }

  // Weeks (handles "2 weeks ago", "1w ago", "posted 3 weeks ago")
  m = lower.match(/(?:posted\s*)?(\d+)\+?\s*(?:weeks?|wks?|w)\b\s*(?:ago)?/i);
  if (m) {
    return new Date(now.getTime() - parseInt(m[1], 10) * 7 * 24 * 60 * 60 * 1000);
  }

  // Months (handles "1 month ago", "2 months ago", "1mo ago")
  m = lower.match(/(?:posted\s*)?(\d+)\+?\s*(?:months?|mos?|mo)\b\s*(?:ago)?/i);
  if (m) {
    return new Date(now.getTime() - parseInt(m[1], 10) * 30 * 24 * 60 * 60 * 1000);
  }

  // Standard parse fallback
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    return parsed;
  }

  return null;
}

/**
 * Calculates posting freshness relative to reference date (defaults to current time)
 */
function calculatePostingFreshness(postingDateStr, refDate = new Date()) {
  const refTime = refDate instanceof Date ? refDate.getTime() : new Date(refDate).getTime();
  const parsed = parseRelativeDate(postingDateStr, new Date(refTime));

  if (!parsed || isNaN(parsed.getTime())) {
    return {
      posting_date: new Date(refTime).toISOString(),
      posting_age_days: 0,
      is_within_30_days: true,
      freshness_label: 'Today'
    };
  }

  const postingTime = parsed.getTime();
  const diffMs = refTime - postingTime;
  const ageDays = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
  const isWithin30 = ageDays <= 30;

  let freshnessLabel = `${ageDays}d ago`;
  if (ageDays === 0) freshnessLabel = 'Today';
  else if (ageDays === 1) freshnessLabel = 'Yesterday';
  else if (ageDays > 30) freshnessLabel = `${Math.round(ageDays / 30)}mo ago (>30d old)`;

  return {
    posting_date: parsed.toISOString(),
    posting_age_days: ageDays,
    is_within_30_days: isWithin30,
    freshness_label: freshnessLabel
  };
}

module.exports = {
  parseRelativeDate,
  calculatePostingFreshness
};
