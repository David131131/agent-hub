// Explicit opt-in smoke test. Pass only trusted static export directories.
// No script, server, dependency, model or install command is run on the host.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./validation915Harness.cjs');

harness(async ({ run, home }) => {
  const dirs = process.argv.slice(2);
  assert(dirs.length > 0);
  for (const [i, dir] of dirs.entries()) {
    const target = path.join(home, String(i));
    assert(fs.lstatSync(dir).isDirectory());
    assert(!fs.existsSync(path.join(dir, 'package.json')));
    fs.cpSync(dir, target, {
      recursive: true,
      filter(file) {
        const stat = fs.lstatSync(file);
        return !path.basename(file).startsWith('.') && (stat.isDirectory() ||
          stat.isFile() && stat.nlink === 1 && stat.size <= 12 * 1024 * 1024 &&
          /\.(?:html|css|js|png|jpe?g|webp|svg)$/i.test(file));
      },
    });
    const { checks } = await run(target, { extended: true });
    assert(checks.length >= 3 && checks.every(c => c.state !== 'failed'));
  }
});
