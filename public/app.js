// NASR Explorer SPA — renders any dataset's dashboard.json. No build step.
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PALETTE = ['#4fb3ff', '#3ecf8e', '#f5b942', '#ef6461', '#b18cff', '#5ad1d1', '#ff8fc7', '#9ccc65', '#ffa25c', '#8ea2b8', '#6c8cff', '#e0d06b'];
const fmt = (v) => (typeof v === 'number' ? v.toLocaleString() : v ?? '');

Chart.defaults.color = '#8ea2b8';
Chart.defaults.borderColor = '#2a3a50';
Chart.defaults.maintainAspectRatio = false;

const state = { datasets: [], ds: null, config: null, cycle: null, filters: {}, charts: [], maps: [] };

async function api(path, opts) {
  const r = await fetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const qs = (extra = {}) => new URLSearchParams(
  Object.fromEntries(Object.entries({ cycle: state.cycle, ...state.filters, ...extra }).filter(([, v]) => v))
).toString();

const decode = (field, code) => {
  const name = state.config.codes?.[field]?.[code ?? ''];
  return name ? (code ? `${code} · ${name}` : name) : code ?? '—';
};

// ---------- boot / routing ----------
async function boot() {
  state.datasets = await api('/api/datasets');
  renderNav();
  const id = location.hash.replace('#/', '') || state.datasets[0]?.id;
  if (id) await openDataset(id);
  else $('#dsTitle').textContent = 'No datasets defined — run npm run new-dataset <ID>';
}
window.addEventListener('hashchange', () => openDataset(location.hash.replace('#/', '')));

function renderNav() {
  $('#dsNav').innerHTML = state.datasets.map((d) =>
    `<a href="#/${esc(d.id)}" class="${d.id === state.ds ? 'active' : ''}">${esc(d.id)}
      <small>${d.cycles.length ? `${d.cycles.length} cycle(s) · latest ${esc(d.cycles[0].cycle)}` : 'no data loaded'}</small></a>`
  ).join('');
}

async function openDataset(id) {
  if (!id || id === state.ds && state.config) return;
  state.ds = id;
  state.filters = {};
  state.config = await api(`/api/${encodeURIComponent(id)}/config`);
  state.cycle = state.config.cycles[0]?.cycle || null;
  const m = state.config.manifest;
  $('#dsTitle').textContent = m.title || id;
  $('#dsDesc').textContent = m.description || '';
  $('#pdfLink').hidden = !state.config.hasPdf;
  $('#pdfLink').href = `/api/${encodeURIComponent(id)}/docs/layout.pdf`;
  $('#cycleSel').innerHTML = state.config.cycles.length
    ? state.config.cycles.map((c, i) => `<option value="${esc(c.cycle)}">${esc(c.cycle)}${i === 0 ? ' (latest)' : ''}</option>`).join('')
    : '<option value="">— no data —</option>';
  await renderFilters();
  renderNav();
  renderSections();
}

async function renderFilters() {
  const box = $('#filters');
  box.innerHTML = '';
  for (const f of state.config.dashboard.filters || []) {
    const opts = state.cycle ? await api(`/api/${state.ds}/filter/${f.id}?${qs()}`) : [];
    const lab = document.createElement('label');
    lab.innerHTML = `${esc(f.label)} <select data-f="${esc(f.id)}"><option value="">All</option>${
      opts.map((o) => `<option value="${esc(o.value)}" ${state.filters[f.id] === String(o.value) ? 'selected' : ''}>${esc(o.label ?? o.value)}</option>`).join('')}</select>`;
    lab.querySelector('select').onchange = (e) => { state.filters[f.id] = e.target.value || null; renderSections(); };
    box.appendChild(lab);
  }
}

$('#cycleSel').onchange = async (e) => { state.cycle = e.target.value; await renderFilters(); renderSections(); };

// ---------- sections (collapsible, lazy-rendered, state remembered) ----------
const collapseKey = (sid) => `nasr:collapsed:${state.ds}:${sid}`;
const isCollapsed = (s) => {
  const v = localStorage.getItem(collapseKey(s.id));
  return v === null ? !!s.collapsed : v === '1';
};

function destroyAll() {
  state.charts.forEach((c) => c.destroy());
  state.maps.forEach((m) => m.remove());
  state.charts = []; state.maps = [];
}

function renderSections() {
  destroyAll();
  const root = $('#sections');
  root.innerHTML = '';
  if (!state.cycle) {
    root.innerHTML = `<div class="section"><div class="body"><p class="note">No data loaded for ${esc(state.ds)} yet. Click <b>Load new cycle</b> and drop the CSVs (and the layout PDF).</p></div></div>`;
  }
  for (const s of state.config.dashboard.sections) {
    if (!state.cycle && s.special !== 'glossary') continue;
    const el = document.createElement('section');
    el.className = 'section' + (isCollapsed(s) ? ' collapsed' : '');
    el.innerHTML = `<header><span class="chev">▾</span><span class="icon">${esc(s.icon || '•')}</span><h2>${esc(s.title)}</h2></header><div class="body"></div>`;
    el.querySelector('header').onclick = () => {
      const now = !el.classList.contains('collapsed');
      el.classList.toggle('collapsed', now);
      localStorage.setItem(collapseKey(s.id), now ? '1' : '0');
      if (!now && !el.dataset.rendered) renderSectionBody(s, el);
    };
    root.appendChild(el);
    if (!isCollapsed(s)) renderSectionBody(s, el);
  }
}

function setAll(collapsed) {
  state.config.dashboard.sections.forEach((s) => localStorage.setItem(collapseKey(s.id), collapsed ? '1' : '0'));
  renderSections();
}
$('#expandAll').onclick = () => setAll(false);
$('#collapseAll').onclick = () => setAll(true);

function renderSectionBody(s, el) {
  el.dataset.rendered = '1';
  const body = $('.body', el);
  body.innerHTML = s.description ? `<p class="desc">${esc(s.description)}</p>` : '';
  if (s.special === 'explorer') return renderExplorer(body);
  if (s.special === 'glossary') return renderGlossary(body);
  const grid = document.createElement('div');
  grid.className = 'grid';
  body.appendChild(grid);
  for (const p of s.panels || []) {
    const box = document.createElement('div');
    box.className = `panel span-${p.span || (p.type === 'kpis' || p.type === 'map' ? 3 : 1)}`;
    box.innerHTML = `${p.title ? `<h3>${esc(p.title)}</h3>` : ''}<div class="content"><p class="note">Loading…</p></div>`;
    grid.appendChild(box);
    loadPanel(s, p, $('.content', box));
  }
}

async function loadPanel(s, p, el) {
  try {
    const res = await api(`/api/${state.ds}/panel/${s.id}/${p.id}?${qs()}`);
    if (res.error) return (el.innerHTML = `<p class="err">${esc(res.error)}</p>`);
    if (res.note) return (el.innerHTML = `<p class="note">${esc(res.note)}</p>`);
    if (!res.rows.length) return (el.innerHTML = '<p class="note">No rows</p>');
    (RENDERERS[p.type] || RENDERERS.table)(p, res.rows, el);
  } catch (e) {
    el.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}

// ---------- panel renderers ----------
function chartBox(el, p) {
  el.innerHTML = `<div class="chart" style="height:${p.height || 280}px"><canvas></canvas></div>`;
  return $('canvas', el);
}
const labelsOf = (p, rows) => rows.map((r) => (p.decode ? decode(p.decode, r.label) : r.label ?? '—'));

function simpleChart(type, extra = {}) {
  return (p, rows, el) => {
    const multi = ['pie', 'doughnut', 'polarArea'].includes(type);
    state.charts.push(new Chart(chartBox(el, p), {
      type,
      data: {
        labels: labelsOf(p, rows),
        datasets: [{
          data: rows.map((r) => r.value),
          backgroundColor: multi ? PALETTE.map((c) => c + (type === 'polarArea' ? '99' : '')) : PALETTE[0],
          borderColor: type === 'line' ? PALETTE[0] : multi ? '#16202e' : undefined,
          fill: type === 'line' ? { target: 'origin', above: '#4fb3ff22' } : undefined,
          tension: 0.25,
        }],
      },
      options: {
        ...extra,
        plugins: {
          legend: { display: multi, position: 'right' },
          tooltip: { callbacks: { label: (c) => ` ${fmt(c.raw)}${p.format === 'pct' ? '%' : ''}` } },
        },
        scales: multi && type !== 'polarArea' ? {} : type === 'polarArea' ? { r: { ticks: { backdropColor: 'transparent' } } }
          : { [extra.indexAxis === 'y' ? 'x' : 'y']: { beginAtZero: true, max: p.format === 'pct' ? 100 : undefined } },
      },
    }));
  };
}

const RENDERERS = {
  bar: simpleChart('bar'),
  hbar: simpleChart('bar', { indexAxis: 'y' }),
  line: simpleChart('line'),
  pie: simpleChart('pie'),
  doughnut: simpleChart('doughnut'),
  polar: simpleChart('polarArea'),

  stacked(p, rows, el) {
    const labels = [...new Set(rows.map((r) => r.label))];
    const series = [...new Set(rows.map((r) => r.series))];
    state.charts.push(new Chart(chartBox(el, p), {
      type: 'bar',
      data: {
        labels,
        datasets: series.map((s, i) => ({
          label: s ?? '—',
          backgroundColor: /IFR/.test(s) ? '#3ecf8e' : /RESTRICT/.test(s) ? '#f5b942' : /SHUT|DECOM|OUT/.test(s) ? '#ef6461' : PALETTE[(i + 4) % PALETTE.length],
          data: labels.map((l) => rows.find((r) => r.label === l && r.series === s)?.value || 0),
        })),
      },
      options: { indexAxis: 'y', scales: { x: { stacked: true }, y: { stacked: true } } },
    }));
  },

  scatter(p, rows, el) {
    state.charts.push(new Chart(chartBox(el, p), {
      type: 'scatter',
      data: { datasets: [{ data: rows.map((r) => ({ x: r.x, y: r.y, l: r.label })), backgroundColor: '#4fb3ff88', pointRadius: 3 }] },
      options: {
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${c.raw.l}: ${fmt(c.raw.x)}, ${fmt(c.raw.y)}` } } },
        scales: { x: { title: { display: !!p.xLabel, text: p.xLabel } }, y: { title: { display: !!p.yLabel, text: p.yLabel } } },
      },
    }));
  },

  kpis(p, rows, el) {
    el.innerHTML = `<div class="kpis">${rows.map((r) =>
      `<div class="kpi"><div class="v">${esc(fmt(r.value))}</div><div class="l">${esc(r.label)}</div><div class="h">${esc(r.hint || '')}</div></div>`).join('')}</div>`;
  },

  table(p, rows, el) {
    const cols = Object.keys(rows[0]);
    el.innerHTML = `<div class="tbl-wrap"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(fmt(r[c]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <div class="hint">${rows.length} row(s)</div>`;
  },

  map(p, rows, el) {
    el.innerHTML = '<div class="map"></div>';
    const map = L.map($('.map', el), { preferCanvas: true }).setView([39, -98], 4);
    state.maps.push(map);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap &copy; CARTO', maxZoom: 18,
    }).addTo(map);
    const groups = [...new Set(rows.map((r) => r.grp))];
    const color = Object.fromEntries(groups.map((g, i) => [g, PALETTE[i % PALETTE.length]]));
    const layers = {};
    for (const g of groups) layers[`<span style="color:${color[g]}">●</span> ${esc(p.decode ? decode(p.decode, g) : g)}`] = L.layerGroup().addTo(map);
    const layerFor = Object.fromEntries(groups.map((g, i) => [g, Object.values(layers)[i]]));
    for (const r of rows) {
      L.circleMarker([r.lat, r.lon], { radius: 4, color: color[r.grp], weight: 1, fillOpacity: 0.8 })
        .bindPopup(`<b>${esc(r.label)}</b><br>${esc(r.info || '')}<br><a href="#" data-key='${esc(JSON.stringify({ SITE_NO: r.SITE_NO, SITE_TYPE_CODE: r.SITE_TYPE_CODE, RWY_END_ID: r.RWY_END_ID }))}' class="open-detail">Full details →</a>`)
        .addTo(layerFor[r.grp]);
    }
    L.control.layers(null, layers, { collapsed: false }).addTo(map);
    map.on('popupopen', (e) => {
      const a = e.popup.getElement().querySelector('.open-detail');
      if (a) a.onclick = (ev) => { ev.preventDefault(); openDetail(JSON.parse(a.dataset.key)); };
    });
    if (rows.length) map.fitBounds(rows.map((r) => [r.lat, r.lon]), { maxZoom: 9, padding: [20, 20] });
    setTimeout(() => map.invalidateSize(), 50);
  },
};

// ---------- explorer & detail drill-down ----------
function renderExplorer(body) {
  const ex = state.config.manifest.explorer;
  if (!ex) return (body.innerHTML += '<p class="note">No explorer configured in manifest.json</p>');
  const wrap = document.createElement('div');
  wrap.innerHTML = `<input type="search" placeholder="Search ${esc(ex.searchColumns.join(', '))}…" style="width:100%;margin-bottom:10px" /><div class="out"></div>`;
  body.appendChild(wrap);
  const input = $('input', wrap), out = $('.out', wrap);
  let t;
  const run = async () => {
    const { rows } = await api(`/api/${state.ds}/explore?${qs({ q: input.value })}`);
    if (!rows.length) return (out.innerHTML = '<p class="note">No matches</p>');
    const cols = ex.columns.filter((c) => !state.config.manifest.recordKey.includes(c) || c === 'RWY_END_ID');
    out.innerHTML = `<div class="tbl-wrap"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${
      rows.map((r, i) => `<tr class="click" data-i="${i}">${cols.map((c) => `<td>${cellHtml(c, r[c])}</td>`).join('')}</tr>`).join('')
    }</tbody></table></div><div class="hint">${rows.length}${rows.length === 500 ? '+' : ''} result(s) — click a row for details</div>`;
    out.querySelectorAll('tr.click').forEach((tr) => (tr.onclick = () => openDetail(rows[tr.dataset.i])));
  };
  input.oninput = () => { clearTimeout(t); t = setTimeout(run, 250); };
  run();
}

function cellHtml(col, v) {
  if (col === 'COMPONENT_STATUS' && v) {
    const cls = /IFR/.test(v) ? 'good' : /RESTRICT/.test(v) ? 'warn' : 'bad';
    return `<span class="pill ${cls}">${esc(v)}</span>`;
  }
  if (state.config.codes[col] && v != null) return `<span title="${esc(state.config.codes[col][v] || '')}">${esc(v)}</span>`;
  return esc(fmt(v));
}

async function openDetail(rec) {
  const m = state.config.manifest;
  const key = Object.fromEntries(m.recordKey.map((k) => [k, rec[k]]));
  const data = await api(`/api/${state.ds}/detail?${qs({ key: JSON.stringify(key) })}`);
  const main = data[m.explorer?.table]?.[0] || rec;
  $('#detailTitle').textContent = (m.explorer?.titleTemplate || '').replace(/\{(\w+)\}/g, (_, k) => main[k] ?? '') || JSON.stringify(key);
  const gl = state.config.glossary || {};
  const describe = (table, col) => gl[table]?.[col] || gl.COMMON?.[col] || '';
  const common = new Set(['EFF_DATE', 'SITE_NO', 'SITE_TYPE_CODE', 'STATE_CODE', 'ARPT_ID', 'CITY', 'COUNTRY_CODE', 'RWY_END_ID', 'ILS_LOC_ID', 'SYSTEM_TYPE_CODE', 'CYCLE']);
  let html = '';
  for (const [table, rows] of Object.entries(data)) {
    const label = m.tables[table]?.label || table;
    html += `<div class="detail-block"><h4>${esc(label)} <span class="hint">(${rows.length})</span></h4>`;
    if (!rows.length) html += '<div class="hint">None</div>';
    else if (table.endsWith('_RMK')) {
      html += `<table><tbody>${rows.map((r) => `<tr><td class="hint">${esc(r.REF_COL_NAME)}</td><td>${esc(r.REMARK)}</td></tr>`).join('')}</tbody></table>`;
    } else {
      for (const r of rows) {
        html += `<div class="kv">${Object.entries(r).filter(([k]) => table === m.explorer?.table || !common.has(k)).map(([k, v]) =>
          `<div title="${esc(describe(table, k))}"><span>${esc(k)}:</span> ${state.config.codes[k] ? esc(decode(k, v)) : esc(fmt(v))}</div>`).join('')}</div>`;
        if (rows.length > 1) html += '<hr style="border-color:var(--line)">';
      }
    }
    html += '</div>';
  }
  $('#detailBody').innerHTML = html;
  $('#detailDlg').showModal();
}
$('#detailClose').onclick = () => $('#detailDlg').close();

// ---------- glossary ----------
function renderGlossary(body) {
  const { structure, glossary, codes } = state.config;
  const tables = Object.keys(structure).length ? Object.keys(structure) : Object.keys(state.config.manifest.tables);
  if (!tables.length) return (body.innerHTML += '<p class="note">Upload the *_CSV_DATA_STRUCTURE.csv and layout PDF to populate this.</p>');
  let html = `<input type="search" placeholder="Filter fields…" style="width:100%;margin-bottom:10px" />`;
  for (const t of tables) {
    const cols = structure[t] || {};
    html += `<div class="detail-block"><h4>${esc(t)}</h4><div class="tbl-wrap"><table><thead><tr><th>Field</th><th>Description</th><th>Type</th><th>Nullable</th><th>Codes</th></tr></thead><tbody>${
      Object.entries(cols).map(([c, info]) => `<tr><td><code>${esc(c)}</code></td><td>${esc(glossary[t]?.[c] || glossary.COMMON?.[c] || '')}</td>
        <td>${esc(info.type === 'REAL' ? 'NUMBER' : 'TEXT')} ${esc(info.maxLength)}</td><td>${info.nullable ? 'yes' : ''}</td>
        <td class="hint">${codes[c] ? esc(Object.entries(codes[c]).filter(([k]) => k).map(([k, v]) => `${k}=${v}`).join(', ')) : ''}</td></tr>`).join('')
    }</tbody></table></div></div>`;
  }
  body.insertAdjacentHTML('beforeend', html);
  $('input', body).oninput = (e) => {
    const q = e.target.value.toLowerCase();
    body.querySelectorAll('tbody tr').forEach((tr) => (tr.style.display = tr.textContent.toLowerCase().includes(q) ? '' : 'none'));
  };
}

// ---------- upload ----------
const dlg = $('#uploadDlg'), drop = $('#drop'), log = $('#uploadLog');
$('#uploadBtn').onclick = () => { log.textContent = ''; dlg.showModal(); };
$('#uploadClose').onclick = () => dlg.close();
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', async (e) => uploadFiles(await filesFromDrop(e.dataTransfer)));
$('#fileInput').onchange = (e) => uploadFiles([...e.target.files]);

async function filesFromDrop(dt) {
  // Supports dropped folders via webkitGetAsEntry
  const out = [];
  const walk = (entry) => new Promise((res) => {
    if (entry.isFile) return entry.file((f) => { out.push(f); res(); });
    const reader = entry.createReader();
    const readAll = () => reader.readEntries(async (ents) => {
      if (!ents.length) return res();
      await Promise.all(ents.map(walk)); readAll();
    });
    readAll();
  });
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files];
  await Promise.all(entries.map(walk));
  return out;
}

async function uploadFiles(files) {
  files = files.filter((f) => /\.(csv|pdf|zip)$/i.test(f.name));
  if (!files.length) return (log.textContent = 'No CSV, PDF or ZIP files found.');
  log.textContent = `Uploading ${files.length} file(s)…\n`;
  const fd = new FormData();
  files.forEach((f) => fd.append('files', f, f.name));
  try {
    const r = await api('/api/upload', { method: 'POST', body: fd });
    log.textContent += r.loaded.map((l) => `✓ ${l.dataset}/${l.table}  cycle ${l.cycle}  ${l.rows.toLocaleString()} rows`).join('\n') + '\n';
    log.textContent += r.docs.map((d) => `📄 ${d}`).join('\n') + '\n';
    log.textContent += r.skipped.map((s) => `– skipped ${s}`).join('\n') + '\n';
    log.textContent += r.warnings.map((w) => `⚠ ${w}`).join('\n') + '\n';
    Object.entries(r.pruned).forEach(([d, c]) => (log.textContent += `🗑 ${d}: removed old cycles ${c.join(', ')}\n`));
    log.textContent += 'Done.';
    state.datasets = await api('/api/datasets');
    const ds = state.ds; state.ds = null; state.config = null;
    await openDataset(r.loaded[0]?.dataset || ds);
  } catch (e) {
    log.textContent += `✗ ${e.message}`;
  }
}

// ---------- "+" box: create a new dataset ----------
const addDlg = $('#addDlg'), addDrop = $('#addDrop'), addLog = $('#addLog');
let addPending = [];
const openAdd = () => {
  addPending = []; addLog.textContent = ''; $('#addList').textContent = '';
  $('#addId').value = ''; $('#addTitle').value = ''; $('#addFiles').value = '';
  addDlg.showModal(); $('#addId').focus();
};
$('#addBox').onclick = openAdd;
$('#addBox').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAdd(); } };
$('#addClose').onclick = () => addDlg.close();

function setAddFiles(files) {
  addPending = files.filter((f) => /\.(csv|pdf|zip)$/i.test(f.name));
  $('#addList').textContent = addPending.length ? `${addPending.length} file(s): ${addPending.map((f) => f.name).join(', ')}` : '';
  // Suggest the ID from the common filename prefix (ATC_BASE.csv -> ATC)
  const m = addPending.map((f) => f.name.match(/^([A-Za-z0-9]+)_/)?.[1]).find(Boolean);
  if (m && !$('#addId').value) $('#addId').value = m.toUpperCase();
}
['dragenter', 'dragover'].forEach((ev) => addDrop.addEventListener(ev, (e) => { e.preventDefault(); addDrop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => addDrop.addEventListener(ev, (e) => { e.preventDefault(); addDrop.classList.remove('over'); }));
addDrop.addEventListener('drop', async (e) => setAddFiles(await filesFromDrop(e.dataTransfer)));
$('#addFiles').onchange = (e) => setAddFiles([...e.target.files]);

$('#addCreate').onclick = async () => {
  const id = $('#addId').value.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,30}$/.test(id)) return (addLog.textContent = 'Enter a dataset ID like ATC (letters, digits, underscore).');
  const fd = new FormData();
  fd.append('id', id);
  fd.append('title', $('#addTitle').value.trim());
  addPending.forEach((f) => fd.append('files', f, f.name));
  addLog.textContent = `Creating ${id}${addPending.length ? ` and loading ${addPending.length} file(s)` : ''}…\n`;
  try {
    const { created, report } = await api('/api/datasets', { method: 'POST', body: fd });
    addLog.textContent += `✓ Created datasets/${created.id}/ with tables ${created.tables.join(', ')}\n`;
    addLog.textContent += `  record key: ${created.recordKey.join(', ') || '(none found — set recordKey in manifest.json)'}\n`;
    report.loaded.forEach((l) => (addLog.textContent += `✓ ${l.table}  cycle ${l.cycle}  ${l.rows.toLocaleString()} rows\n`));
    report.docs.forEach((d) => (addLog.textContent += `📄 ${d}\n`));
    report.warnings.forEach((w) => (addLog.textContent += `⚠ ${w}\n`));
    addLog.textContent += `Done — edit datasets/${created.id}/dashboard.json to add charts.`;
    state.datasets = await api('/api/datasets');
    state.ds = null; state.config = null;
    location.hash = `#/${created.id}`;
    await openDataset(created.id);
  } catch (e) {
    addLog.textContent += `✗ ${e.message}`;
  }
};

boot().catch((e) => ($('#dsTitle').textContent = 'Error: ' + e.message));
