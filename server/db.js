// Single DB adapter. Swap this module to move storage (e.g. to Snowflake).
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { DB_PATH } = require('./config');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS _cycles (
    dataset   TEXT NOT NULL,
    cycle     TEXT NOT NULL,
    loaded_at TEXT NOT NULL,
    files     TEXT NOT NULL,
    PRIMARY KEY (dataset, cycle)
  );
`);

const quoteIdent = (s) => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) throw new Error(`Invalid identifier: ${s}`);
  return `"${s}"`;
};

function tableExists(name) {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name);
}

function tableColumns(name) {
  return db.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all().map((c) => c.name);
}

module.exports = { db, quoteIdent, tableExists, tableColumns };
