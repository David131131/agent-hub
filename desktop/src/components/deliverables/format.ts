import { tr, language } from '../../i18n/index.js';
export function sizeLabel(bytes?: number) {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return tr("大小未记录");
  if (bytes < 1024) return bytes + ' B';
  const unit = bytes < 1024 ** 2 ? 1 : bytes < 1024 ** 3 ? 2 : 3;
  return Number((bytes / 1024 ** unit).toFixed(1)) + ' ' + ['B', 'KB', 'MB', 'GB'][unit];
}

export function dateLabel(time?: number) {
  if (time == null || !Number.isFinite(new Date(time).getTime())) return tr("时间未记录");
  return new Date(time).toLocaleString(language(), {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

// Bound both DOM size and allocation, including for extremely wide spreadsheets.
export function readTable(text: string, separator: ',' | '\t', maxRows = 150, maxCols = 40) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let limited = false;
  const push = () => {
    if (row.length < maxCols) row.push(cell);
    else limited = true;
    cell = '';
  };
  const input = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; ++i) {
    const c = input[i];
    if (rows.length >= maxRows) {
      limited = true;
      break;
    }
    if (quoted && c === '"') {
      if (input[i + 1] === '"') { cell += '"'; ++i; }
      else quoted = false;
    } else if (!quoted && !cell && c === '"') {
      quoted = true;
    } else if (!quoted && c === separator) {
      push();
    } else if (!quoted && (c === '\r' || c === '\n')) {
      if (c === '\r' && input[i + 1] === '\n') ++i;
      push();
      rows.push(row);
      row = [];
    } else {
      cell += c;
    }
  }
  if (rows.length < maxRows && (cell || row.length || (input && !/[\r\n]$/.test(input)))) {
    push();
    rows.push(row);
  }
  return { rows, limited, quoted };
}

// Show the actual lines. Never run a quadratic comparison over an unbounded log.
export function lineChanges(oldText: string, newText: string) {
  const a = oldText ? oldText.split(/\r?\n/, 601) : [];
  const b = newText ? newText.split(/\r?\n/, 601) : [];
  const limited = a.length > 600 || b.length > 600;
  const n = Math.min(600, a.length);
  const m = Math.min(600, b.length);
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; --i) {
    for (let j = m - 1; j >= 0; --j) {
      dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const lines: { before?: number; after?: number; content: string }[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      lines.push({ content: a[i], before: ++i, after: ++j });
    } else if (j === m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) {
      lines.push({ content: a[i], before: ++i });
    } else {
      lines.push({ content: b[j], after: ++j });
    }
  }
  return { lines, limited };
}
