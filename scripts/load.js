#!/usr/bin/env node
// Usage: npm run load -- <zip|folder|file> [more...]
// Loads a new 28-day cycle (or re-loads one). With no args, loads data/inbox.
const path = require('path');
const { ingest } = require('../server/ingest');
const { processInbox } = require('../server/server');

(async () => {
  const args = process.argv.slice(2);
  if (!args.length) return processInbox();
  const r = await ingest(args.map((a) => path.resolve(a)));
  r.docs.forEach((d) => console.log('  doc  ' + d));
  r.skipped.forEach((s) => console.log('  skip ' + s));
  r.warnings.forEach((w) => console.warn('  !    ' + w));
  Object.entries(r.pruned).forEach(([d, c]) => console.log(`  pruned ${d}: ${c.join(', ')}`));
  console.log(`Done: ${r.loaded.length} table(s) loaded.`);
})().catch((e) => { console.error(e.message); process.exit(1); });
