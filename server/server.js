const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { db, quoteIdent, tableExists } = require('./db');
const datasets = require('./datasets');
const { ingest, collectFiles } = require('./ingest');
const { createDataset } = require('./scaffold');
const cfg = require('./config');

const app = express();
app.use(express.json());
app.use(express.static(path.join(cfg.ROOT, 'public')));

const cyclesOf = (id) =>
  db.prepare(`SELECT cycle, loaded_at, files FROM _cycles WHERE dataset=? ORDER BY cycle DESC`).all(id)
    .map((r) => ({ ...r, files: JSON.parse(r.files) }));

function ctx(req) {
  const ds = datasets.get(req.params.ds);
  if (!ds) throw Object.assign(new Error('Unknown dataset'), { status: 404 });
  const cycles = cyclesOf(ds.id).map((c) => c.cycle);
  const cycle = cycles.includes(req.query.cycle) ? req.query.cycle : cycles[0] || null;
  const prev = cycles[cycles.indexOf(cycle) + 1] || null;
  const filters = {};
  for (const f of ds.dashboard.filters || []) filters[f.id] = req.query[f.id] ? String(req.query[f.id]) : null;
  return { ds, cycle, prev, params: { cycle, prev, ...filters } };
}

const wrap = (fn) => (req, res) => {
  try { res.json(fn(req, res)); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
};

app.get('/api/datasets', wrap(() =>
  Object.values(datasets.all()).map((d) => ({
    id: d.id, title: d.manifest.title, description: d.manifest.description, order: d.manifest.order ?? 99,
    cycles: cyclesOf(d.id),
  })).sort((a, b) => a.order - b.order)
));

app.get('/api/:ds/config', wrap((req) => {
  datasets.reload(); // pick up dashboard.json / codes.json edits on browser refresh
  const { ds } = ctx(req);
  const hasPdf = fs.existsSync(path.join(ds.dir, 'docs', 'layout.pdf'));
  return { id: ds.id, manifest: ds.manifest, dashboard: ds.dashboard, codes: ds.codes,
    glossary: ds.glossary, structure: ds.structure, hasPdf, cycles: cyclesOf(ds.id) };
}));

app.get('/api/:ds/filter/:fid', wrap((req) => {
  const { ds, params } = ctx(req);
  const f = (ds.dashboard.filters || []).find((x) => x.id === req.params.fid);
  if (!f || !params.cycle) return [];
  return db.prepare(f.sql).all(params);
}));

// Panel SQL lives in trusted dashboard.json; the client only sends panel ids + bound params.
app.get('/api/:ds/panel/:sid/:pid', wrap((req) => {
  const { ds, params } = ctx(req);
  const section = ds.dashboard.sections.find((s) => s.id === req.params.sid);
  const panel = section?.panels.find((p) => p.id === req.params.pid);
  if (!panel) throw Object.assign(new Error('Unknown panel'), { status: 404 });
  if (!params.cycle) return { rows: [], empty: true };
  if (panel.needsPrev && !params.prev) return { rows: [], note: 'Load at least two cycles to see changes.' };
  try { return { rows: db.prepare(panel.sql).all(params) }; }
  catch (e) { return { rows: [], error: e.message }; }
}));

// Generic explorer over the manifest's main table
app.get('/api/:ds/explore', wrap((req) => {
  const { ds, params } = ctx(req);
  const ex = ds.manifest.explorer;
  if (!ex || !params.cycle || !tableExists(ex.table)) return { rows: [] };
  const q = `%${String(req.query.q || '').trim()}%`;
  const where = ex.searchColumns.map((c) => `${quoteIdent(c)} LIKE @q`).join(' OR ');
  const filt = (ds.dashboard.filters || []).filter((f) => f.column)
    .map((f) => `(@${f.id} IS NULL OR ${quoteIdent(f.column)} = @${f.id})`).join(' AND ');
  const sql = `SELECT ${ex.columns.map(quoteIdent).join(',')} FROM ${quoteIdent(ex.table)}
    WHERE CYCLE=@cycle AND (${where}) ${filt ? 'AND ' + filt : ''} ORDER BY ${ex.orderBy || '1'} LIMIT 500`;
  return { rows: db.prepare(sql).all({ ...params, q }) };
}));

// All rows across all tables sharing the record key (drill-down)
app.get('/api/:ds/detail', wrap((req) => {
  const { ds, params } = ctx(req);
  const keyCols = ds.manifest.recordKey;
  const key = JSON.parse(String(req.query.key || '{}'));
  const out = {};
  for (const t of Object.keys(ds.manifest.tables)) {
    if (!tableExists(t)) continue;
    const where = keyCols.map((c) => `${quoteIdent(c)} = ?`).join(' AND ');
    out[t] = db.prepare(`SELECT * FROM ${quoteIdent(t)} WHERE CYCLE=? AND ${where}`)
      .all(params.cycle, ...keyCols.map((c) => key[c] ?? null));
  }
  return out;
}));

app.get('/api/:ds/docs/layout.pdf', (req, res) => {
  const ds = datasets.get(req.params.ds);
  const p = ds && path.join(ds.dir, 'docs', 'layout.pdf');
  if (!p || !fs.existsSync(p)) return res.status(404).end();
  res.type('application/pdf').sendFile(p);
});

app.delete('/api/:ds/cycles/:cycle', wrap((req) => {
  const ds = datasets.get(req.params.ds);
  if (!ds) throw Object.assign(new Error('Unknown dataset'), { status: 404 });
  db.transaction(() => {
    for (const t of Object.keys(ds.manifest.tables))
      if (tableExists(t)) db.prepare(`DELETE FROM ${quoteIdent(t)} WHERE CYCLE=?`).run(req.params.cycle);
    db.prepare(`DELETE FROM _cycles WHERE dataset=? AND cycle=?`).run(ds.id, req.params.cycle);
  })();
  return { ok: true };
}));

fs.mkdirSync(cfg.UPLOAD_TMP, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      req.uploadDir ||= fs.mkdtempSync(path.join(cfg.UPLOAD_TMP, 'u-'));
      cb(null, req.uploadDir);
    },
    filename: (req, file, cb) => cb(null, path.basename(file.originalname).replace(/[^\w.() -]/g, '_')),
  }),
  fileFilter: (req, file, cb) => cb(null, /\.(csv|pdf|zip)$/i.test(file.originalname)),
  limits: { fileSize: 1024 * 1024 * 1024 },
});

app.post('/api/upload', upload.array('files'), async (req, res) => {
  try {
    if (!req.uploadDir) return res.status(400).json({ error: 'No CSV, PDF or ZIP files received' });
    const report = await ingest([req.uploadDir], { log: () => {} });
    fs.rmSync(req.uploadDir, { recursive: true, force: true });
    res.json(report);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// "+" box: create a new dataset from its files (tables + starter dashboard inferred from CSV headers)
app.post('/api/datasets', upload.array('files'), async (req, res) => {
  const cleanup = () => req.uploadDir && fs.rmSync(req.uploadDir, { recursive: true, force: true });
  try {
    const id = String(req.body.id || '').trim().toUpperCase();
    const headers = {};
    if (req.uploadDir) {
      for (const f of collectFiles([req.uploadDir])) {
        const name = path.basename(f).replace(/\s*\(\d+\)/g, '').replace(/\.csv$/i, '').toUpperCase();
        if (!f.toLowerCase().endsWith('.csv') || !name.startsWith(`${id}_`) || /_CSV_DATA_STRUCTURE$/.test(name)) continue;
        const first = fs.readFileSync(f, 'utf8').split(/\r?\n/, 1)[0].replace(/^\uFEFF/, '');
        headers[name] = first.split(',').map((h) => h.replace(/^"|"$/g, '').trim());
      }
    }
    const created = createDataset(id, String(req.body.title || '').trim(), headers);
    datasets.reload();
    const report = req.uploadDir ? await ingest([req.uploadDir], { log: () => {} }) : { loaded: [], docs: [], skipped: [], warnings: [], pruned: {} };
    cleanup();
    res.json({ created: { id: created.id, tables: created.tables, recordKey: created.recordKey }, report });
  } catch (e) {
    cleanup();
    res.status(e.status || 500).json({ error: e.message });
  }
});

async function processInbox() {
  fs.mkdirSync(cfg.INBOX_DIR, { recursive: true });
  const items = fs.readdirSync(cfg.INBOX_DIR).filter((f) => !f.startsWith('.'));
  if (!items.length) return;
  console.log(`Inbox: loading ${items.length} item(s)...`);
  const report = await ingest(items.map((f) => path.join(cfg.INBOX_DIR, f)));
  const cycle = report.loaded[0]?.cycle || 'unknown';
  const dest = path.join(cfg.ARCHIVE_DIR, cycle);
  fs.mkdirSync(dest, { recursive: true });
  for (const f of items) fs.renameSync(path.join(cfg.INBOX_DIR, f), path.join(dest, f));
  report.warnings.forEach((w) => console.warn('  ! ' + w));
}

module.exports = { app, processInbox };

if (require.main === module) {
  processInbox()
    .catch((e) => console.error('Inbox load failed:', e.message))
    .finally(() => app.listen(cfg.PORT, () => console.log(`NASR app on http://localhost:${cfg.PORT}`)));
}
