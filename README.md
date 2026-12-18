# NASR Explorer

A local Node.js app for the FAA NASR 28-day subscription CSVs. Each dataset (ILS, ATC, Airways, …) is defined by a folder of JSON files. Dashboards are made of collapsible sections, and every 28-day cycle is kept side by side.

## Run

```bash
npm install
npm run load -- data/raw/ILS      # or a zip, or individual files
npm start                         # http://localhost:3000
```

## Replacing data every 28 days

Use any of these:

| How | What happens |
| --- | --- |
| UI → **Load new cycle** → drop the FAA zip, a folder or files | Uploaded, routed and loaded |
| `npm run load -- ~/Downloads/28DaySubscription.zip` | Same, from the CLI (nested zips are fine) |
| Copy files into `data/inbox/` and restart the server or run `npm run load` | Loaded, then moved to `data/archive/<cycle>/` |

- **Routing:** files go to a dataset by name, e.g. `ILS_GS.csv` → ILS / table `ILS_GS`. Browser suffixes such as ` (1)` are ignored.
- **Dating:** every row is stamped with `CYCLE`, taken from `EFF_DATE`, so you never date anything by hand.
- **Atomic replace:** re-loading the same cycle replaces it in one transaction, so a failed load leaves the old data intact.
- **Retention:** the last `NASR_KEEP_CYCLES` cycles are kept (default 6, `0` = all).
- **Comparing cycles:** the cycle dropdown switches between cycles, and the *Changes since previous cycle* section diffs them.
- **Validation:** headers are checked against `*_CSV_DATA_STRUCTURE.csv`. New columns are added automatically and reported as warnings.
- **Docs:** loading a layout PDF (any PDF whose name contains the dataset ID) updates the in-app field glossary and the *Layout PDF* link.

## Adding a dataset (ATC, Airways, …)

**In the app:** click the gray **"Add dataset +"** box in the sidebar, then enter an ID (e.g. `ATC`) and drop its files (`ATC_*.csv`, `ATC_CSV_DATA_STRUCTURE.csv`, layout PDF). The app reads the CSV headers to work out the tables and join key, builds a starter dashboard (counts, by-state chart, map if there are coordinates, explorer, glossary) and loads the data.

**From the CLI:**

```bash
npm run new-dataset -- ATC "ATC — Air Traffic Control" ATC_BASE ATC_ATIS ATC_SVC ATC_RMK
npm run load -- path/to/ATC_files      # CSVs + ATC_CSV_DATA_STRUCTURE.csv + layout PDF
```

Then edit `datasets/ATC/`:

- `manifest.json`: tables, `recordKey` (the join key from the PDF's "ordered by"), and explorer columns
- `codes.json`: code → meaning lookups from the PDF, used by `"decode"` and shown in the glossary
- `dashboard.json`: sections and panels

## Dashboard panel reference

Each section has `{ id, title, icon, description?, collapsed?, panels: [...] }`. A section can be special: `"special": "explorer"` or `"glossary"`.

Each panel is `{ id, type, title, span (1–3), sql, decode?, height?, needsPrev? }`. The SQL can use `@cycle`, `@prev` (the previous cycle) and every filter id (e.g. `@state`).

| type | columns the SQL must return |
| --- | --- |
| `kpis` | `label, value, hint` |
| `bar`, `hbar`, `line`, `pie`, `doughnut`, `polar` | `label, value` |
| `stacked` | `label, series, value` |
| `scatter` | `x, y, label` |
| `map` | `lat, lon, grp, label, info` (+ record-key columns for drill-down) |
| `table` | anything |

Edits to `dashboard.json` / `codes.json` show up on a browser refresh. Collapsed/expanded state is saved per browser.

## Deploy with Docker (server / VM)

```bash
# copy the nasr-app folder to the server, then:
docker compose up -d --build        # http://<server>:3000  (NASR_PORT=8080 to change)
docker compose logs -f              # the first start loads the bundled ILS cycle
```

- Data (`nasr.db`, inbox, archive) lives in the `nasr-data` volume. Datasets added with the "+" box live in `nasr-datasets`. Both survive rebuilds and restarts.
- To load a new cycle, use the UI, or run `docker compose exec nasr node scripts/load.js /app/data/inbox` after copying files into the volume.
- To update the code, run `docker compose up -d --build`. The volumes are kept. Datasets already in the volume are not overwritten by the image, so if you edit `datasets/ILS/*.json` in the repo, copy them in with `docker compose cp datasets/ILS nasr:/app/datasets/`.
- Backup: `docker compose cp nasr:/app/data/nasr.db ./nasr-backup.db`
- There is no login. Keep port 3000 on a private network, or put it behind a reverse proxy (nginx/Caddy) with authentication and TLS, because anyone who can reach it can upload data.

## Storage

SQLite lives at `data/nasr.db` (override with `NASR_DB`). All DB access goes through `server/db.js`, so you can swap that module to move to another store.
