/**
 * Validates all JSON files in the repository to catch syntax errors
 * or leftover Git conflict markers before deploying or committing.
 */

const fs = require('fs');
const path = require('path');

const CONFLICT_REGEX = /^(<<<<<<<|=======|>>>>>>>)/m;
const IGNORE_DIRS = new Set(['node_modules', '.git']);

let totalChecked = 0;
let failures = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!IGNORE_DIRS.has(entry.name)) {
        walk(path.join(dir, entry.name));
      }
      continue;
    }

    if (!entry.name.endsWith('.json')) continue;

    const fullPath = path.join(dir, entry.name);
    totalChecked++;

    try {
      const content = fs.readFileSync(fullPath, 'utf8');
      if (CONFLICT_REGEX.test(content)) {
        console.error(`[FAIL] Conflict markers detected in: ${fullPath}`);
        failures++;
        continue;
      }
      JSON.parse(content);
    } catch (err) {
      console.error(`[FAIL] Invalid JSON in ${fullPath}: ${err.message}`);
      failures++;
    }
  }
}

walk(process.cwd());

if (failures > 0) {
  console.error(`\n❌ JSON validation failed: ${failures} / ${totalChecked} file(s) invalid.`);
  process.exit(1);
}

console.log(`✅ All ${totalChecked} JSON files are valid and conflict-free.`);
