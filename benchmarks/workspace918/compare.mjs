// Read side-by-side JSONL runs. A missing measurement must never turn into "0 ms".
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { sizes, anchors } from './fixtures.mjs';

export const buildVersions = new Map([
  [917, '0.9.17'], [918, '0.9.18'], [919, '0.9.19'], ['beta1', '1.0.0-beta.1'], ['beta2', '1.0.0-beta.2'],
]);

export function distribution(values) {
  const a = values.filter(Number.isFinite).sort((x, y) => x - y);
  const n = a.length;
  if (!n) return { n: 0 };
  const middle = Math.floor(n / 2);
  return {
    n,
    min: a[0],
    median: rounded((a[middle] + a[n - 1 - middle]) / 2),
    p95: a[Math.ceil(0.95 * n) - 1],
    max: a.at(-1),
  };
}
const rounded = (x) => Math.round(x * 100) / 100;
const numbers = (rows, column = 'value') => distribution(rows.map((row) => row[column]));
const inMetric = (rows, name) => rows.filter((r) => r.metric === name);
const firstOnly = (rows) => rows.filter((r) => r.row === 0);
const repeats = (rows) => rows.filter((r) => r.row > 0);
function reader(root, build) {
  return (label, mode, required = true) => {
    const file = join(root, label + '-' + build + (mode === 'soak' ? '' : '-' + mode) + '.jsonl');
    if (!required && !existsSync(file)) return [];
    const lines = readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    const data = lines.map((s) => JSON.parse(s));
    assert(
      data.every((r) => r.mode === mode && r.version === buildVersions.get(build)),
      file,
    );
    return data;
  };
}
function searchInfo(entries) {
  return {
    time: numbers(entries),
    first: distribution(entries.filter((e) => e.found && e.first > 0).map((e) => e.first)),
    scanned: numbers(entries, 'files'),
    hits: numbers(entries, 'found'),
    expected: numbers(entries, 'expected'),
    full: entries.filter((e) => !e.partial && e.found === e.expected).length,
  };
}
function repository(data, n) {
  const group = data.filter((r) => r.n === n);
  const rows = (key) => inMetric(group, key);
  const names = rows('filename'),
    results = rows('content'),
    git = rows('git');
  for (const r of results) assert.equal(r.expected, anchors(n).length);
  const good = names.filter((r) => r.found);
  return {
    n,
    open: numbers(rows('open')),
    tree: numbers(rows('tree')),
    read: numbers(rows('read')),
    names: {
      all: names.length,
      found: good.length,
      cold: numbers(firstOnly(names)),
      hot: numbers(repeats(names)),
      partial: names.filter((r) => r.partial).length,
    },
    cold: searchInfo(firstOnly(results)),
    hot: searchInfo(repeats(results)),
    excluded: rows('excluded').map((e) => e.found),
    git: numbers(git),
    changes: numbers(git, 'changes'),
    limited: git.filter((e) => e.partial).length,
    diff: numbers(rows('diff')),
    lag: numbers(group, 'lag'),
    rss: numbers(rows('done'), 'rss'),
  };
}
export function stressReport(data) {
  const pick = (key) => inMetric(data, key);
  const sessions = pick('tabs'),
    steady = pick('steady'),
    bursts = pick('burst'),
    closed = pick('closed'),
    base = sessions[0],
    end = steady.at(-1);
  if (!end) return;
  assert.equal(sessions.length, 1);
  for (const [i, s] of steady.entries()) {
    assert.equal(s.row, i);
    assert.equal(bursts[i].events, 120 * (i + 1));
  }
  // A long sleep can add many minutes of wall time to just one cycle.
  // Preserve all raw samples. Only use equal-duration pairs for activity ratios.
  const interrupted = new Set();
  let cycle = 0;
  for (const row of data) {
    if (row.metric === 'suspend' || row.metric === 'resume') interrupted.add(cycle);
    if (row.metric === 'steady') cycle++;
  }
  let last = base;
  const points = steady.map((s) => {
    const duration = s.seconds - (last.seconds ?? 0);
    assert(duration > 0);
    const secondsCPU = s.cumulative - last.cumulative;
    const cpu = rounded((secondsCPU * 100) / duration);
    const wall = s.wall - (last.wall ?? 0);
    const delta = s.requests - last.requests;
    last = s;
    return {
      seconds: s.seconds,
      ...(s.mode === 'soak'
        ? {
            duration: rounded(duration),
            wall: rounded(wall),
            secondsCPU,
            gap:
              interrupted.has(s.row) ||
              ![duration, wall].every((t) => t >= 59 && t <= 75) ||
              Math.abs(wall - duration) > 5,
          }
        : {}),
      cpu,
      rss: s.rss,
      heap: s.heap,
      nodes: s.nodes,
      ipc: delta,
      frame: bursts[s.row].frame,
      lag: bursts[s.row].lag,
    };
  });
  const phases = [...bursts.slice(0, steady.length), ...steady];
  return {
    cycles: steady.length,
    seconds: end.seconds,
    wall: end.wall,
    events: bursts[end.row].events,
    cpu: rounded((100 * (end.cumulative - base.cumulative)) / end.seconds),
    ipc: end.requests - base.requests,
    peak: numbers(phases, 'rss').max,
    heap: numbers(steady, 'heap'),
    memory: numbers(steady, 'rss'),
    last: numbers(steady.slice(-10), 'rss'),
    nodes: numbers(steady, 'nodes'),
    frame: numbers(points, 'frame'),
    lag: numbers(points, 'lag'),
    busyInput: numbers(pick('busyInput')),
    tabs: numbers(sessions),
    tabSwitch: numbers(pick('tabSwitch')),
    closed: closed.map(({ children, terminals, previews }) => ({ children, terminals, previews })),
    points,
  };
}

export function compareCycles(reports) {
  assert.equal(reports.length, 2);
  const cycles = Math.min(...reports.map((r) => r.points.length));
  const rows = Array.from({ length: cycles }, (_, i) => i);
  const paired = rows.filter((i) => reports.every((r) => r.points[i].gap === false));
  const comparable = new Set(paired);
  return {
    cycles,
    matched: paired.length,
    excluded: rows.filter((i) => !comparable.has(i)).map((i) => i + 1),
    versions: reports.map((r) => {
      if (!paired.length) return {};
      const sum = (key) => paired.reduce((n, i) => n + r.points[i][key], 0);
      return {
        cpu: rounded((sum('secondsCPU') * 100) / sum('duration')),
        ipc: sum('ipc'),
        memory: distribution(paired.map((i) => r.points[i].rss)),
      };
    }),
  };
}

export function collect(root, label, build, soakLabel = 'soak') {
  const get = reader(root, build);
  const read = (mode) => get(label, mode);
  const cold = read('cold'),
    warm = read('warm'),
    files = read('files'),
    ui = read('interaction'),
    hist = read('history'),
    idle = read('idle'),
    activity = read('activity');
  const starts = (rows) => inMetric(rows, 'startup');
  for (const rows of [files, ui, hist, idle, activity]) {
    assert(
      starts(rows).length > 0 && starts(rows).length === inMetric(rows, 'complete').length,
      'Unfinished benchmark',
    );
  }
  const checks = inMetric(hist, 'history'),
    inputs = inMetric(hist, 'input'),
    opened = inMetric(hist, 'switchLarge'),
    switches = inMetric(hist, 'switchSmall');
  const query = inMetric(ui, 'uiContent');
  const begin = inMetric(idle, 'idleStart');
  const cpu = distribution(inMetric(idle, 'idle').map((r, i) => rounded(20 * (r.cumulative - begin[i].cumulative))));
  const trace = get(label, 'transcript', false);
  const turns = inMetric(trace, 'turn');
  const normal = turns.filter((e) => e.row > 1 && !e.missing);
  if (trace.length) {
    assert(
      starts(trace).length === inMetric(trace, 'complete').length && turns.length === 8 * starts(trace).length,
      'Unfinished transcript',
    );
    assert(turns.every((e) => e.count === 10040 + e.row * 2));
  }
  const profile = {
    version: cold[0].version,
    launch: { early: numbers(cold, 'early'), input: numbers(cold, 'input'), warm: numbers(inMetric(warm, 'warm')) },
    projects: sizes.map((n) => repository(files, n)),
    interactive: {
      switch: numbers(inMetric(ui, 'interactive'), 'switched'),
      cold: searchInfo(firstOnly(query)),
      hot: searchInfo(repeats(query)),
      input: numbers(inMetric(ui, 'whileSearching')),
      cycles: inMetric(ui, 'races').length,
      lag: numbers(query, 'lag'),
    },
    history: {
      input: numbers(inputs),
      initial: numbers(firstOnly(checks)),
      hot: numbers(checks.filter((r) => r.row !== 0 && r.row !== 5)),
      expired: numbers(checks.filter((r) => r.row === 5)),
      hits: numbers(checks, 'hits'),
      partial: checks.filter((r) => r.partial).length,
      small: numbers(switches),
      large: numbers(opened),
      all: numbers([...opened, ...switches]),
    },
    transcript: trace.length
      ? {
          stable: numbers(normal),
          all: numbers(turns),
          lag: numbers(normal, 'lag'),
          payload: numbers(normal, 'bytes'),
          messages: numbers(normal, 'messages'),
          deltas: numbers(normal, 'deltas'),
          recovered: turns.filter((t) => t.missing).length,
        }
      : undefined,
    activity: stressReport(activity),
    idle: cpu,
    soak: stressReport(get(soakLabel, 'soak', false)),
  };
  if (build !== 917) {
    for (const p of profile.projects) {
      assert(p.names.all > 0 && p.names.all === p.names.found && p.names.partial === 0);
      assert(p.cold.full > 0 && p.cold.full === p.cold.time.n && p.hot.full === p.hot.time.n);
      assert(p.excluded.length && p.excluded.every((n) => n === 0));
    }
    assert(profile.interactive.cycles === starts(ui).length && profile.interactive.cold.full === starts(ui).length);
    assert(profile.history.hits.min === 1000 && profile.history.partial === 0);
    assert(profile.interactive.hot.full === profile.interactive.hot.time.n);
  }
  return profile;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, label = 'round1', soak = 'soak'] = process.argv.slice(2);
  assert(dir, 'Usage: node benchmarks/workspace918/compare.mjs RESULTS_DIR [PREFIX] [SOAK_PREFIX]');
  const pair = existsSync(join(dir,label+'-beta2-cold.jsonl')) ? ['beta1','beta2'] : existsSync(join(dir,label+'-beta1-cold.jsonl')) ? [919, 'beta1'] : [917, 918];
  const profiles = pair.map((build) => collect(dir, label, build, soak));
  if (profiles.every((p) => p.soak)) {
    const comparison = compareCycles(profiles.map((p) => p.soak));
    profiles.forEach((p, i) => {
      const { versions, ...stats } = comparison;
      p.soak.comparable = { ...stats, ...versions[i] };
    });
  }
  console.log(JSON.stringify(profiles, null, 2));
}
