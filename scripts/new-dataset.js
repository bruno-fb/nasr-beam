#!/usr/bin/env node
// Usage: npm run new-dataset -- ATC "ATC — Air Traffic Control" [TABLE_1 TABLE_2 ...]
// (Same as clicking the "+" box in the app.)
const { createDataset } = require('../server/scaffold');

const [id, title, ...tables] = process.argv.slice(2);
if (!id) {
  console.error('Usage: npm run new-dataset -- <ID> ["Title"] [TABLE_1 TABLE_2 ...]');
  process.exit(1);
}
try {
  const r = createDataset(id, title, Object.fromEntries(tables.map((t) => [t.toUpperCase(), null])));
  console.log(`Created datasets/${r.id}/ — now load its files: npm run load -- <folder>`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
