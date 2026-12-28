// Offline audit of the accompanying aggregate CSV files. No provider access.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

function records(name) {
  const [head, ...lines] = readFileSync(new URL('../../docs/benchmarks/' + name + '-0916.csv', import.meta.url), 'utf8')
    .trimEnd().split(/\r?\n/);
  const names = head.split(',');
  assert.equal(new Set(names).size, names.length);
  return lines.map((line) => {
    // Tables contain only identifiers, numbers and single-word statuses.
    assert(!line.includes('"'), 'Unexpected quoted field');
    const values = line.split(',');
    assert.equal(values.length, names.length);
    return Object.fromEntries(names.map((k, i) => [k, values[i]]));
  });
}
const read = (r, k) => r[k] ? Number(r[k]) : NaN;
function sum(rows, key) {
  return rows.reduce((total, r) => total + read(r, key), 0);
}
function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
}
const round = (v) => Number.isFinite(v) ? Math.round(v * 10) / 10 : null;
const passed = (r) => r.status === 'passed' || r.status === 'true';

function cost(rows, seconds = 'wall') {
  const ok = rows.filter(passed).length;
  const total = sum(rows, 'total');
  const net = sum(rows, 'net');
  const wall = sum(rows, seconds);
  return {
    attempts: rows.length, passed: ok, total: round(total), net: round(net), seconds: round(wall),
    perSuccess: ok ? round(total / ok) : null, secondsPerSuccess: ok ? round(wall / ok) : null,
  };
}

// A symmetric arithmetic split of the observed difference, not a causal model.
// For each pair, stage tokens = receipt count * mean tokens per receipt.
function stageBreakdown(pairs) {
  let count = 0, size = 0, delta = 0, n = 0;
  for (const [a, b] of pairs) {
    const x = read(a, 'selfN'), y = read(b, 'selfN');
    const ax = read(a, 'self') / x, by = read(b, 'self') / y;
    if (!(x > 0 && y > 0 && Number.isFinite(ax + by))) continue;
    count += (y - x) * (ax + by) / 2;
    size += (by - ax) * (x + y) / 2;
    delta += read(b, 'self') - read(a, 'self');
    n++;
  }
  assert(Math.abs(count + size - delta) < 1e-6);
  return n ? { pairs: n, receiptCount: round(count), receiptSize: round(size), delta } : null;
}

// Check whether a single pair drives the sign. This range is not a confidence interval.
function omitOne(values) {
  if (values.length < 3) return null;
  const medians = values.map((_, i) => median(values.filter((_, k) => i !== k)));
  return [round(Math.min(...medians)), round(Math.max(...medians))];
}

function compare(rows, left, right) {
  const runs = rows.filter((r) => r.arm === right);
  const matches = runs.map((b) => {
    const a = rows.find((r) => r.arm === left && r.kind === b.kind && r.pair === b.pair);
    assert(a && ['model', 'provider', 'effort', 'cli', 'seed'].every((k) => a[k] === b[k]));
    return [a, b];
  });
  const valid = matches.filter((pair) => pair.every(passed));
  const changes = {};
  for (const key of ['total', 'self', 'net', 'selfN', 'wall', 'before', 'selfCache', 'selfNet', 'after', 'post', 'tail', 'tailN', 'tailNet']) {
    const pairs = valid.filter(([a, b]) => read(a, key) > 0 && Number.isFinite(read(b, key)));
    if (!pairs.length) continue;
    const ratios = pairs.map(([a, b]) => (read(b, key) / read(a, key) - 1) * 100);
    const from = sum(pairs.map(([a]) => a), key);
    const to = sum(pairs.map(([, b]) => b), key);
    changes[key] = {
      pairs: pairs.length, lower: ratios.filter((d) => d < 0).length,
      medianPct: round(median(ratios)), aggregatePct: round((to / from - 1) * 100),
      medianRangeOmitOne: omitOne(ratios),
      difference: round(to - from),
    };
  }
  return { [left]: cost(matches.map(([a]) => a)), [right]: cost(runs), validPairs: valid.length, changes,
    stageBreakdown: stageBreakdown(valid), receiptGroups: receiptGroups(valid) };
}

// Descriptive groups for the self-check diagnostics in the report.
function receiptGroups(pairs) {
  const groups = {};
  for (const [a, b] of pairs) {
    const d = read(b, 'selfN') - read(a, 'selfN');
    if (!Number.isFinite(d)) continue;
    const arm = d === 0 ? 'unchanged' : d < 0 ? 'fewer' : 'more';
    const row = groups[arm] ??= { tasks: [], previous: 0, current: 0 };
    row.tasks.push(a.kind + a.pair);
    row.previous += read(a, 'self');
    row.current += read(b, 'self');
  }
  return groups;
}

const primary = records('calls');
const extra = records('additional');
assert.equal(new Set(primary.map((r) => r.kind + r.pair + '-' + r.arm)).size, primary.length);
assert.equal(new Set(extra.map((r) => r.task + r.number + '-' + r.arm)).size, extra.length);
for (const row of [...primary, ...extra]) {
  if (row.total) assert.equal(read(row, 'total'), read(row, 'input') + read(row, 'output'));
  if (row.net) assert.equal(read(row, 'net') + read(row, 'cache'), read(row, 'total'));
  if (row.self) {
    assert.equal(read(row, 'self'), read(row, 'selfCache') + read(row, 'selfNet'));
    assert.equal(read(row, 'total'), read(row, 'self') + read(row, 'before'));
    assert(read(row, 'lastObservedFileSec') > 0 && read(row, 'lastObservedFileSec') <= read(row, 'wall'));
    for (const [a,b] of [['tail','self'], ['tailN','selfN'], ['tailNet','selfNet']]) {
      assert(read(row, a) >= 0 && read(row, a) <= read(row, b));
    }
  }
  if (row.id) {
    assert.equal(row.id, 'real' + row.kind + row.pair + '-' + row.arm);
    assert.equal(row.mode, ({ '916e': 'economy', '916n': 'native' })[row.arm] ?? 'smart');
    assert.equal(row.liveAllowed, String(row.arm === '916t'));
    if (passed(row)) {
      assert.equal(row.passed, row.totalChecks);
      assert.equal(row.failed, '0');
      assert.equal(row.skipped, '0');
    }
  }
}
const report = {};
for (const name of ['codex', 'gemini', 'A', 'B', 'C', 'D']) {
  const records = primary.filter((r) => r.provider === name || r.kind === name);
  const group = { primary: compare(records, '915', '916') };
  for (const arm of ['916n', '916e', '916t']) {
    if (records.some((r) => r.arm === arm)) group[arm] = compare(records, '916', arm);
  }
  report[name] = group;
}
for (const task of ['E', 'F', 'G', 'H']) {
  report[task] = {};
  for (const arm of ['915', '916']) {
    const rows = extra.filter((r) => r.task === task && r.arm === arm && /^\d+$/.test(r.number));
    report[task][arm] = cost(rows, 'seconds');
  }
}
const search = primary.filter(r => r.kind === 'C');
report.searchUi = { attempts: search.length, passed: search.filter(r => r.searchUi === 'true').length };
const primaryCodex = primary.filter(r => r.provider === 'codex' && ['915', '916'].includes(r.arm));
const observed = primaryCodex.filter(r => r.duplicates !== '');
report.repeatEvidence = {
  attempts: primaryCodex.length, observed: observed.length, unknown: primaryCodex.length - observed.length,
  consecutiveMatches: sum(observed, 'duplicates'),
};
report.sequence = {};
for (const arm of ['915', '916']) {
  const rows = extra.filter(r => r.task === 'E' && r.arm === arm && /^\d+$/.test(r.number));
  const middle = rows.filter(r => read(r, 'number') >= 5 && read(r, 'number') <= 8);
  assert.equal(rows.length, 10);
  assert.equal(middle.length, 4);
  report.sequence[arm] = {
    sentCharacters: sum(rows, 'hostChars'), toolEvents: sum(rows, 'toolEvents'),
    rounds5to8: { ...cost(middle, 'seconds'), toolEvents: sum(middle, 'toolEvents') },
  };
}
report.sameCandidate = extra.filter((r) => r.number === 'fork' || r.number === 'continue');
const detail = new URL('../../docs/benchmarks/calibration-0916.csv', import.meta.url);
if (existsSync(detail)) {
  // Follow-up trials used a different default policy and/or a smaller task.
  // They must never replace a pair or enter the original version summary.
  const checks = records('calibration');
  assert.deepEqual(checks.map(r => r.task + '-' + r.arm), ['volume-before', 'desk-after', 'volume-after']);
  assert.equal(checks[0].source, primary.find(r => r.arm === '916').source);
  assert.notEqual(checks[0].source, checks[1].source);
  assert.equal(checks[1].source, checks[2].source);
  // Counts include failures and supporting experiments. Only the matched
  // pairs above measure version changes. Keep each provider's unit separate.
  assert.deepEqual(checks.map(r => r.member), ['codex', 'gemini', 'codex']);
  for (const row of checks) {
    if (row.total) assert.equal(read(row, 'total'), read(row, 'input') + read(row, 'output'));
    if (row.net) assert.equal(read(row, 'net') + read(row, 'cache'), read(row, 'total'));
    if (row.afterPageN) {
      assert.equal(read(row, 'liveRuns'), 1);
      assert(read(row, 'afterPage') <= read(row, 'total'));
      assert(read(row, 'afterPageNet') <= read(row, 'net'));
      assert(read(row, 'afterPagePost') <= read(row, 'afterPage'));
    }
  }
  assert.equal(primary.length, 38);
  assert.equal(extra.length, 28);
  report.consumption = {};
  for (const name of ['codex', 'gemini']) {
    const original = primary.filter(r => r.provider === name);
    const aux = name === 'codex' ? extra : [];
    const followup = checks.filter(r => r.member === name);
    const rows = [...original, ...aux, ...followup];
    report.consumption[name] = {
      primaryAndModes: original.length, supplementary: aux.length, followup: followup.length,
      count: rows.length, total: round(sum(rows, 'total')), net: round(sum(rows, 'net')),
    };
  }
  report.verify = checks.map(r => ({
    passed: r.phase === 'completed' && (r.task === 'volume'
      ? ['scope', 'assets', 'static', 'complete'].every(k => r[k] === 'true') &&
        r.volume === '14' && r.controls === '25' && r.errors === '0' && r.denied === '0'
      : r.desk === '23' && r.deskFail === '0' && r.deskSkip === '0'),
    task: r.task, source: r.source, member: r.member,
    total: read(r, 'total'), net: read(r, 'net'), seconds: read(r, 'wall'),
    checks: r.task === 'volume' ? read(r, 'volume') + read(r, 'controls') : read(r, 'desk'),
    target: r.task === 'volume' ? 39 : 23,
    afterPage: r.afterPageN ? {
      checkSeconds: read(r, 'liveDuration'), receipts: read(r, 'afterPageN'),
      total: read(r, 'afterPage'), net: read(r, 'afterPageNet'), excludingFirst: read(r, 'afterPagePost'),
    } : null,
    coverage: r.task === 'volume' ? {
      liveRuns: read(r, 'liveRuns'), lastLivePass: read(r, 'livePass'), lastLiveSkip: read(r, 'liveSkip'),
      lastLiveFail: read(r, 'liveFail'), localPass: read(r, 'localPass'), localSkip: read(r, 'localSkip'),
      localFail: read(r, 'localFail'),
    } : null,
  }));
  // The single follow-up is a check of the decision, not a new paired trial.
  report.deskFollowup = {
    samePromptAsNative: checks[1].sameAsNative === 'true',
    smart: cost(primary.filter(r => r.kind === 'D' && r.arm === '916')),
    native: cost(primary.filter(r => r.kind === 'D' && r.arm === '916n')),
    followup: report.verify[1],
  };
}
console.log(JSON.stringify(report, null, 2));
