// desktop/node_modules/.bin/electron desktop/test/validation916.electron.cjs
// Real hidden renderer, main-process resource snapshots and the same Node bridge
// used by the CLI. No account, model, installation or remote requests.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
const harness = require('./validation915Harness.cjs');

harness(async ({ home, run }) => {
  const outfile = path.join(home, 'tool.cjs');
  buildSync({
    stdin: {
      contents:
        'export * from "./desktop/electron/workSessions/pageTool.ts";export * from "./src/core/validation916/mcp.ts";',
      resolveDir: path.resolve(__dirname, '../..'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    outfile,
  });
  const { openPageTool, createPageSession, pageArgs } = require(outfile);
  const cwd = path.join(home, 'work');
  fs.mkdirSync(path.join(cwd, 'assets', 'js'), { recursive: true });
  const write = (text) => fs.writeFileSync(path.join(cwd, 'assets', 'js', 'site.js'), text);
  fs.writeFileSync(
    path.join(cwd, 'index.html'),
    '<!doctype html><meta charset="utf-8"><h1>Demo</h1><script src="assets/js/site.js"></script>',
  );
  write('document.body.style.width="1337px";throw Error("private-value");');
  const summary = { mode: 'smart', scope: 'standard', checks: 0 };
  let valid = true;
  const ctrl = new AbortController();
  const watchdog = setTimeout(() => ctrl.abort(), 60000);
  const page = createPageSession({
    cwd,
    extended: false,
    repeat: false,
    summary,
    verify: async () => assert(valid),
    report: () => {},
    check: async ({ root, ...opts }) => (await run(root, opts)).checks,
  });
  const tool = await openPageTool(cwd, ctrl.signal, page);
  const [, override] = pageArgs(tool.bind({ cwd, workerAccess: 'auto', mode: 'worker' }));
  const args = JSON.parse(override.match(/,args=(\[.*\]),cwd=/)[1]);
  const proc = spawn(process.execPath, args, {
    cwd: '/private/tmp',
    env: { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '', NODE_PATH: '' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const gone = new Promise((resolve, reject) => proc.on('exit', resolve).on('error', reject));
  try {
    let id = 0;
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    const send = async (method, params, notification = false) => {
      const expected = notification ? undefined : ++id;
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: expected, method, params }) + '\n');
      if (notification) return;
      const r = await lines.next();
      assert(!r.done);
      const data = JSON.parse(r.value);
      assert.equal(data.id, expected);
      return data.result;
    };
    const call = (action) => send('tools/call', { name: 'validate_page', arguments: { action } });
    await send('initialize', { protocolVersion: '2025-06-18' });
    await send('notifications/initialized', {}, true);
    const problem = await call('check');
    assert(!problem.isError);
    assert.match(problem.content[0].text, /横向溢出/);
    assert.doesNotMatch(problem.content[0].text, /private-value/);
    assert.match((await call('failures')).content[0].text, /失败/);
    write('document.body.style.background="white";');
    assert.match((await call('result')).content[0].text, /无可用/);
    const report = await call('check');
    assert(!report.isError);
    assert.match(report.content[0].text, /抽查通过/);
    assert.match((await call('check')).content[0].text, /未重新执行/);
    assert.equal(summary.livePage.runs, 2);
    assert.equal(summary.livePage.failures, 1);
    assert.equal(summary.livePage.unchanged, 1);
    assert(!(await call('recheck')).isError);
    assert.equal(summary.livePage.runs, 3);
    valid = false;
    assert((await call('result')).isError);
    console.log('acknowledged snapshots, private diagnostics, reuse and revocation', summary.livePage);
  } finally {
    clearTimeout(watchdog);
    await tool.close();
    ctrl.abort();
    assert.equal(await gone, 0);
    assert(!fs.existsSync(args[2]));
  }
});
