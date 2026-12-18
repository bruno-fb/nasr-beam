const path = require('path');

const ROOT = path.resolve(__dirname, '..');

module.exports = {
  ROOT,
  PORT: Number(process.env.PORT) || 3000,
  DB_PATH: process.env.NASR_DB || path.join(ROOT, 'data', 'nasr.db'),
  DATASETS_DIR: path.join(ROOT, 'datasets'),
  INBOX_DIR: path.join(ROOT, 'data', 'inbox'),
  ARCHIVE_DIR: path.join(ROOT, 'data', 'archive'),
  UPLOAD_TMP: path.join(ROOT, 'data', 'tmp'),
  // How many 28-day cycles to keep per dataset (0 = keep all)
  KEEP_CYCLES: Number(process.env.NASR_KEEP_CYCLES ?? 6),
};
