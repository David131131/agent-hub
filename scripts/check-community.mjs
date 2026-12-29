// Offline checks for the community entry points. No API, provider or GitHub access.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = path => readFileSync(resolve(root, path), 'utf8');
const json = path => JSON.parse(read(path));
const { version } = json('package.json');
assert.match(version, /^\d+\.\d+\.\d+(?:-(?:beta|rc)\.[1-9]\d{0,8})?$/);
for (const prefix of ['', 'desktop/', 'desktop/windows/']) {
  const pkg = json(prefix+'package.json');
  const lock = json(prefix+'package-lock.json');
  assert.equal(pkg.license, 'MIT', prefix);
  assert.equal(lock.packages[''].license, pkg.license, prefix);
  if (prefix !== 'desktop/windows/') {
    assert.equal(pkg.version, version, prefix);
    assert.equal(lock.version, version, prefix);
    assert.equal(lock.packages[''].version, version, prefix);
  }
}
assert.match(read('LICENSE'), /^MIT License\n/);
const repo = 'https://github.com/David131131/agent-hub/';
const pages = ['README.md','README.zh-CN.md','CHANGELOG.md','ROADMAP.md','SECURITY.md','PRIVACY.md',
  'CODE_OF_CONDUCT.md','CONTRIBUTING.md','docs/BETA_2.md','docs/PILOT.md','docs/THIRD_PARTY_NOTICES.md','docs/FIRST_RUN.md',
  'docs/WINDOWS.md','.github/PULL_REQUEST_TEMPLATE.md','.github/ISSUE_TEMPLATE/bug_report.yml',
  '.github/ISSUE_TEMPLATE/feature_request.yml','.github/ISSUE_TEMPLATE/config.yml'];
const slug = name => name.toLowerCase().trim().replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').replaceAll(' ', '-');
let count = 0;
for (const page of pages) {
  const text = read(page);
  const here = resolve(root, page);
  assert(!/(?:\/Users\/|[A-Za-z]:\\Users\\|\/private\/var\/folders\/)/i.test(text), 'Local path in '+page);
  const refs = [...text.matchAll(/\]\(([^)\s]+)\)|(?:href|src|srcset)="([^"]+)"|^\s*url:\s*(\S+)/gm)];
  for (const ref of refs) {
    let path = ref[1] ?? ref[2] ?? ref[3];
    let from = dirname(here);
    if (path.startsWith(repo+'issues/new?template=')) {
      path = '.github/ISSUE_TEMPLATE/'+path.slice((repo+'issues/new?template=').length);
      from = root;
    } else if (path.startsWith(repo+'blob/main/')) {
      path = path.slice((repo+'blob/main/').length);
      from = root;
    } else if (path.startsWith('https://')) continue;
    const [file, fragment] = path.split('#');
    const target = file ? resolve(from, decodeURIComponent(file)) : here;
    const name = relative(root,target);
    assert(name && !name.startsWith('..'+sep) && existsSync(target), page+' → '+path);
    if (fragment) {
      const anchors = [...read(target).matchAll(/^#{1,6}\s+(.+)$/gm)].map(m=>slug(m[1]));
      assert(anchors.includes(decodeURIComponent(fragment)), page+' → '+path);
    }
    if (/\.(?:gif|png)$/.test(target)) {
      const head = readFileSync(target).subarray(0, 8).toString('hex');
      assert(target.endsWith('.png') ? head === '89504e470d0a1a0a' : /^47494638(?:37|39)61/.test(head),
        'Invalid showcase image header in '+file);
    }
    count++;
  }
}
console.log('PASS',version,pages.length,'community pages and forms,',count,'local targets, anchors and images');
