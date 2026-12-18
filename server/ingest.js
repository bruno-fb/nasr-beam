// Cycle-aware ingestion: CSV / ZIP (nested ok) / folders / PDFs -> SQLite.
// Each row is stamped with CYCLE (from EFF_DATE). Re-loading a cycle replaces it atomically.
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const { parse } = require('csv-parse/sync');
const { db, quoteIdent, tableExists, tableColumns } = require('./db');
const datasets = require('./datasets');
const { KEEP_CYCLES } = require('./config');

// ---------- file collection ----------
function collectFiles(inputs, tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nasr-'))) {
  const out = [];
  const walk = (p) => {
    const st = fs.statSync(p);
    if (st.isDirectory()) return fs.readdirSync(p).forEach((f) => walk(path.join(p, f)));
    const ext = path.extname(p).toLowerCase();
    if (ext === '.zip') {
      const dest = fs.mkdtempSync(path.join(tmpRoot, 'z-'));
      new AdmZip(p).extractAllTo(dest, true);
      return walk(dest);
    }
    if (ext === '.csv' || ext === '.pdf') out.push(p);
  };
  inputs.forEach(walk);
  return out;
}

// ---------- helpers ----------
const normCycle = (v) => {
  const m = String(v || '').match(/(\d{4})[/-](\d{2})[/-](\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

async function extractGlossary(pdfPath) {
  // Pull "FIELD_NAME – description" lines out of FAA layout PDFs
  const pdf = require('pdf-parse/lib/pdf-parse.js');
  const { text } = await pdf(fs.readFileSync(pdfPath));
  const glossary = {};
  let section = 'COMMON';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const sec = line.match(/^([A-Z0-9_]+) ordered by/i);
    if (sec) section = sec[1].toUpperCase();
    const m = line.match(/^([A-Z][A-Z0-9_]{2,})\s+[–—-]+\s*(.+)$/);
    if (m && !/^[A-Z ]+$/.test(m[2])) (glossary[section] ||= {})[m[1]] ??= m[2].trim();
  }
  return { glossary, text };
}

function ensureTable(table, header, colTypes) {
  const cols = [...header, 'CYCLE'];
  if (!tableExists(table)) {
    const defs = cols.map((c) => `${quoteIdent(c)} ${c === 'CYCLE' ? 'TEXT' : colTypes[c]?.type || 'TEXT'}`);
    db.exec(`CREATE TABLE ${quoteIdent(table)} (${defs.join(', ')})`);
    db.exec(`CREATE INDEX ${quoteIdent(`ix_${table}_cycle`)} ON ${quoteIdent(table)} (CYCLE)`);
    return;
  }
  // FAA occasionally adds columns: evolve schema instead of failing
  const existing = new Set(tableColumns(table));
  for (const c of cols) {
    if (!existing.has(c)) db.exec(`ALTER TABLE ${quoteIdent(table)} ADD COLUMN ${quoteIdent(c)} ${colTypes[c]?.type || 'TEXT'}`);
  }
}

function pruneOldCycles(datasetId, tables) {
  if (!KEEP_CYCLES) return [];
  const old = db
    .prepare(`SELECT cycle FROM _cycles WHERE dataset=? ORDER BY cycle DESC LIMIT -1 OFFSET ?`)
    .all(datasetId, KEEP_CYCLES)
    .map((r) => r.cycle);
  for (const cycle of old) {
    for (const t of tables) if (tableExists(t)) db.prepare(`DELETE FROM ${quoteIdent(t)} WHERE CYCLE=?`).run(cycle);
    db.prepare(`DELETE FROM _cycles WHERE dataset=? AND cycle=?`).run(datasetId, cycle);
  }
  return old;
}

// ---------- main ----------
async function ingest(inputs, { log = console.log } = {}) {
  const files = collectFiles(inputs);
  const report = { loaded: [], docs: [], skipped: [], warnings: [], pruned: {} };

  // 1) docs first (structure CSV + PDFs) so typing uses the newest layout
  for (const f of files) {
    const name = path.basename(f);
    const route = datasets.routeFile(name);
    if (route?.kind === 'structure') {
      const ds = datasets.get(route.dataset);
      fs.mkdirSync(path.join(ds.dir, 'docs'), { recursive: true });
      fs.copyFileSync(f, path.join(ds.dir, 'docs', ds.manifest.structureFile));
      report.docs.push(`${route.dataset}: ${name}`);
    } else if (f.toLowerCase().endsWith('.pdf')) {
      const ds = Object.values(datasets.all()).find((d) =>
        (d.manifest.docPatterns || [d.id]).some((p) => name.toUpperCase().includes(p.toUpperCase()))
      );
      if (!ds) { report.skipped.push(`${name} (no dataset matches this PDF)`); continue; }
      const docsDir = path.join(ds.dir, 'docs');
      fs.mkdirSync(docsDir, { recursive: true });
      fs.copyFileSync(f, path.join(docsDir, 'layout.pdf'));
      try {
        const { glossary, text } = await extractGlossary(f);
        fs.writeFileSync(path.join(docsDir, 'glossary.json'), JSON.stringify(glossary, null, 2));
        fs.writeFileSync(path.join(docsDir, 'layout.txt'), text);
      } catch (e) {
        report.warnings.push(`${name}: could not extract text (${e.message})`);
      }
      report.docs.push(`${ds.id}: ${name}`);
    }
  }
  datasets.reload();

  // 2) data CSVs grouped by dataset+cycle
  const touched = {};
  for (const f of files) {
    const name = path.basename(f);
    if (!name.toLowerCase().endsWith('.csv')) continue;
    const route = datasets.routeFile(name);
    if (route?.kind === 'structure') continue;
    if (!route) { report.skipped.push(`${name} (no dataset manifest claims it)`); continue; }

    const ds = datasets.get(route.dataset);
    const rows = parse(fs.readFileSync(f), { columns: true, skip_empty_lines: true, bom: true, relax_column_count: true });
    if (!rows.length) { report.warnings.push(`${name}: empty file`); continue; }
    const header = Object.keys(rows[0]);
    const colTypes = ds.structure[route.table] || {};
    const cycleCol = ds.manifest.cycleColumn || 'EFF_DATE';
    const cycle = normCycle(rows[0][cycleCol]);
    if (!cycle) { report.warnings.push(`${name}: no valid ${cycleCol}; skipped`); continue; }

    const expected = Object.keys(colTypes);
    const missing = expected.filter((c) => !header.includes(c));
    const extra = expected.length ? header.filter((c) => !expected.includes(c)) : [];
    if (missing.length) report.warnings.push(`${name}: missing columns ${missing.join(', ')}`);
    if (extra.length) report.warnings.push(`${name}: new columns ${extra.join(', ')} (added to table)`);
    const mixed = rows.filter((r) => normCycle(r[cycleCol]) !== cycle).length;
    if (mixed) report.warnings.push(`${name}: ${mixed} rows with a different ${cycleCol}`);

    ensureTable(route.table, header, colTypes);
    const cols = [...header, 'CYCLE'];
    const ins = db.prepare(
      `INSERT INTO ${quoteIdent(route.table)} (${cols.map(quoteIdent).join(',')}) VALUES (${cols.map(() => '?').join(',')})`
    );
    const conv = header.map((c) => (colTypes[c]?.type === 'REAL'
      ? (v) => (v === '' || v == null ? null : Number.isFinite(+v) ? +v : v)
      : (v) => (v === '' ? null : v)));

    // Atomic replace of this table's cycle
    db.transaction(() => {
      db.prepare(`DELETE FROM ${quoteIdent(route.table)} WHERE CYCLE=?`).run(cycle);
      for (const r of rows) ins.run(...header.map((c, i) => conv[i](r[c])), cycle);
    })();

    (touched[`${ds.id}|${cycle}`] ||= []).push(`${route.table}:${rows.length}`);
    report.loaded.push({ dataset: ds.id, table: route.table, cycle, rows: rows.length, file: name });
    log(`  ${route.table.padEnd(16)} cycle ${cycle}  ${rows.length} rows`);
  }

  for (const key of Object.keys(touched)) {
    const [dsId, cycle] = key.split('|');
    const prev = db.prepare(`SELECT files FROM _cycles WHERE dataset=? AND cycle=?`).get(dsId, cycle);
    const merged = { ...(prev ? JSON.parse(prev.files) : {}) };
    touched[key].forEach((s) => { const [t, n] = s.split(':'); merged[t] = +n; });
    db.prepare(`INSERT OR REPLACE INTO _cycles (dataset, cycle, loaded_at, files) VALUES (?,?,?,?)`)
      .run(dsId, cycle, new Date().toISOString(), JSON.stringify(merged));
    const pruned = pruneOldCycles(dsId, Object.keys(datasets.get(dsId).manifest.tables));
    if (pruned.length) report.pruned[dsId] = pruned;
  }
  return report;
}

module.exports = { ingest, collectFiles, normCycle };
