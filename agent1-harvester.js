/**
 * Agent 1 – Live Job Harvester Bridge
 * 
 * All legacy hardcoded/template JOB_SPECS have been removed.
 * Live job discovery is driven strictly by real indexed/API URLs in
 * `agents/discovery-agent.js` and verified by `agents/url-verifier-agent.js`.
 */

const { discoverRealJobUrls } = require('./agents/discovery-agent');

/**
 * Legacy synchronous callers receive an empty list (no fabricated templates).
 */
function harvestFreshJobs() {
  return [];
}

/**
 * Asynchronous real URL-first harvest
 */
async function harvestFreshJobsAsync() {
  return await discoverRealJobUrls();
}

module.exports = {
  harvestFreshJobs,
  harvestFreshJobsAsync
};
