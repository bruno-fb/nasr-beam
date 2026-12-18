// Creates datasets/<ID>/ (manifest, codes, dashboard) — used by the "+" box in the UI and the CLI.
// When CSV headers are known, the starter dashboard is tailored to the actual columns.
const fs = require('fs');
const path = require('path');
const { DATASETS_DIR } = require('./config');

const KEY_CANDIDATES = ['SITE_NO', 'SITE_TYPE_CODE', 'RWY_END_ID', 'FACILITY_ID', 'FAC_ID', 'NAV_ID', 'FIX_ID', 'AWY_ID', 'ARPT_ID'];
const SEARCH_HINT = /(_ID|NAME|CITY|IDENT)$/;

/**
 * @param {string} id            e.g. "ATC"
 * @param {string} title
 * @param {Object<string,string[]>} headers  table -> column names (may be empty)
 */
function createDataset(id, title, headers = {}) {
  const ID = String(id || '').toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,30}$/.test(ID)) throw Object.assign(new Error('Dataset ID must be letters/digits/underscore (e.g. ATC)'), { status: 400 });
  const dir = path.join(DATASETS_DIR, ID);
  if (fs.existsSync(dir)) throw Object.assign(new Error(`Dataset ${ID} already exists`), { status: 409 });

  const tables = Object.keys(headers).length ? Object.keys(headers) : [`${ID}_BASE`, `${ID}_RMK`];
  const base = tables.find((t) => /_BASE$/.test(t)) || tables[0];
  const baseCols = headers[base] || [];
  const all = (c) => tables.every((t) => !headers[t] || headers[t].includes(c));
  const recordKey = KEY_CANDIDATES.filter((c) => baseCols.includes(c) && all(c));
  const hasState = baseCols.includes('STATE_CODE');
  const W = `CYCLE=@cycle${hasState ? ' AND (@state IS NULL OR STATE_CODE=@state)' : ''}`;
  const W_any = (t) => `CYCLE=@cycle${headers[t]?.includes('STATE_CODE') || !headers[t] ? (hasState ? ' AND (@state IS NULL OR STATE_CODE=@state)' : '') : ''}`;
  const explorerCols = baseCols.filter((c) => c !== 'EFF_DATE').slice(0, 10);
  const searchCols = baseCols.filter((c) => SEARCH_HINT.test(c)).slice(0, 5);

  const panels = [{
    id: 'kpis', type: 'kpis', span: 3,
    sql: tables.map((t, i) => `SELECT ${i} o, '${t}' label, COUNT(*) value, 'rows' hint FROM ${t} WHERE ${W_any(t)}`).join(' UNION ALL ') + ' ORDER BY o',
  }];
  if (hasState) panels.push({ id: 'bystate', type: 'hbar', span: 3, title: 'Records by state', height: 460,
    sql: `SELECT STATE_CODE label, COUNT(*) value FROM ${base} WHERE ${W} GROUP BY 1 ORDER BY 2 DESC LIMIT 25` });
  if (baseCols.includes('LAT_DECIMAL') && baseCols.includes('LONG_DECIMAL')) {
    const lbl = searchCols[0] || baseCols[1] || 'CYCLE';
    panels.push({ id: 'map', type: 'map', span: 3, title: 'Locations',
      sql: `SELECT LAT_DECIMAL lat, LONG_DECIMAL lon, ${hasState ? 'STATE_CODE' : "'all'"} grp, ${lbl} label, '' info${recordKey.length ? ', ' + recordKey.join(', ') : ''} FROM ${base} WHERE ${W} AND LAT_DECIMAL IS NOT NULL` });
  }

  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  const write = (f, o) => fs.writeFileSync(path.join(dir, f), JSON.stringify(o, null, 2) + '\n');
  write('manifest.json', {
    title: title || ID,
    description: `FAA NASR ${ID} data.`,
    order: 50,
    cycleColumn: 'EFF_DATE',
    structureFile: `${ID}_CSV_DATA_STRUCTURE.csv`,
    docPatterns: [ID],
    recordKey: recordKey.length ? recordKey : [baseCols[1] || 'EFF_DATE'],
    tables: Object.fromEntries(tables.map((t) => [t, { label: t.replace(`${ID}_`, '').replace(/_/g, ' ') }])),
    explorer: {
      table: base,
      columns: explorerCols.length ? explorerCols : ['CYCLE'],
      searchColumns: searchCols.length ? searchCols : [explorerCols[0] || 'CYCLE'],
      orderBy: '1',
      titleTemplate: `{${searchCols[0] || explorerCols[0] || 'CYCLE'}}`,
    },
  });
  write('codes.json', {});
  write('dashboard.json', {
    filters: hasState ? [{ id: 'state', label: 'State', column: 'STATE_CODE',
      sql: `SELECT DISTINCT STATE_CODE AS value FROM ${base} WHERE CYCLE=@cycle AND STATE_CODE IS NOT NULL ORDER BY 1` }] : [],
    sections: [
      { id: 'overview', title: 'Overview', icon: '◎', description: 'Starter section — edit datasets/' + ID + '/dashboard.json to add charts.', panels },
      { id: 'explorer', title: 'Explorer', icon: '⌕', special: 'explorer' },
      { id: 'glossary', title: 'Field reference', icon: '?', special: 'glossary', collapsed: true },
    ],
  });
  return { id: ID, dir, tables, recordKey };
}

module.exports = { createDataset };
