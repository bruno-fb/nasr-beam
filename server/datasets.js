// Discovers dataset plugins in /datasets/<ID>/ (manifest.json, codes.json, dashboard.json, docs/)
const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');
const { DATASETS_DIR } = require('./config');

const readJson = (p, fallback) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback);

function loadStructure(dir, manifest) {
  // Column types from the FAA *_CSV_DATA_STRUCTURE.csv, if present
  const p = path.join(dir, 'docs', manifest.structureFile || '');
  if (!manifest.structureFile || !fs.existsSync(p)) return {};
  const rows = parse(fs.readFileSync(p), { columns: true, skip_empty_lines: true, bom: true });
  const out = {};
  for (const r of rows) {
    const file = r['CSV File'];
    (out[file] ||= {})[r['Column Name']] = {
      type: /NUMBER/i.test(r['Data Type']) ? 'REAL' : 'TEXT',
      maxLength: r['Max Length'],
      nullable: r['Nullable'] === 'Yes',
    };
  }
  return out;
}

function loadAll() {
  if (!fs.existsSync(DATASETS_DIR)) return {};
  const result = {};
  for (const id of fs.readdirSync(DATASETS_DIR)) {
    const dir = path.join(DATASETS_DIR, id);
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = readJson(manifestPath);
    result[id] = {
      id,
      dir,
      manifest,
      codes: readJson(path.join(dir, 'codes.json'), {}),
      dashboard: readJson(path.join(dir, 'dashboard.json'), { sections: [] }),
      glossary: readJson(path.join(dir, 'docs', 'glossary.json'), {}),
      structure: loadStructure(dir, manifest),
    };
  }
  return result;
}

let cache = loadAll();
const reload = () => (cache = loadAll());
const all = () => cache;
const get = (id) => cache[id];

// Map a filename like "ILS_GS (1).csv" to { dataset, table: "ILS_GS" }
function routeFile(filename) {
  const base = path.basename(filename).replace(/\s*\(\d+\)/g, '').replace(/\.[^.]+$/, '').toUpperCase();
  for (const ds of Object.values(cache)) {
    const tables = Object.keys(ds.manifest.tables);
    if (tables.includes(base)) return { dataset: ds.id, table: base };
    if (ds.manifest.structureFile && base === ds.manifest.structureFile.replace(/\.csv$/i, '').toUpperCase())
      return { dataset: ds.id, kind: 'structure' };
  }
  return null;
}

module.exports = { all, get, reload, routeFile };
