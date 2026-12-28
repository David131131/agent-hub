import { createHash } from 'node:crypto';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { safePart } from '../../../src/core/hubTools/safety.js';
import { projectKey, assertProject } from '../../../src/core/projectIdentity.js';
import type { ValidationSummary } from '../../../src/core/validationPolicy.js';
import type { PageAction } from '../../../src/core/validation916/mcp.js';
import { verificationFeedback, type Check } from '../../../src/core/verification.js';
import { uncertainStation, unverifiedPlayer } from '../../../src/core/verification914/viewport.js';
import { staticSite, SiteCache } from '../../../src/core/verification914/site.js';
import { canonicalPath } from '../../../src/core/windowsPaths.js';
import { bounded } from '../preview.js';
import { isPageResource } from '../projectPreview.js';
import type { Binding } from './coordination.js';

type Stats = NonNullable<ValidationSummary['livePage']>;
type Options = {
  cwd: string;
  cache?: SiteCache;
  check: NonNullable<Binding['batchPage']>;
  extended: boolean;
  repeat: boolean;
  summary: ValidationSummary;
  verify: () => Promise<void>;
  report: () => void;
};
const MB = 1024 * 1024;

// The agent may still be editing this checkout. Freeze only ordinary assets
// already allowed by the offline preview. Do not cache DOMs or persist bytes.
async function freeze(root: string, signal: AbortSignal) {
  const sources = new Map<string, Uint8Array>();
  const paths: string[] = [];
  // Static analysis can depend on the existence of an ordinary file which
  // the renderer cannot load (for example a second .html). Include its
  // identity without serving it or putting its contents in the snapshot.
  const metadata: string[] = [];
  let visited = 0,
    left = 32 * MB;
  async function visit(prefix: string, depth: number) {
    const dir = join(root, prefix);
    if (depth > 12 || (await realpath(dir)) !== dir) throw Error();
    const listing = await opendir(dir);
    for await (const item of listing) {
      signal.throwIfAborted();
      if (++visited > 1200 || (!prefix && /^package\.json$/i.test(item.name))) throw Error();
      if (!safePart(item.name)) continue;
      // Keep the trailing separator out of canonical directory comparisons.
      const name = prefix ? prefix + '/' + item.name : item.name;
      if (item.isDirectory()) await visit(name, depth + 1);
      else if (name === 'index.html' || isPageResource(name)) {
        if (!item.isFile() || paths.length >= 300) throw Error();
        paths.push(name);
      } else {
        const stat = await lstat(join(root, name), { bigint: true });
        metadata.push(JSON.stringify([name, stat.ino.toString(), stat.ctimeNs.toString(), stat.size.toString()]));
      }
    }
  }
  if (!(await lstat(join(root, 'index.html'))).isFile()) throw Error();
  await visit('', 0);
  const hash = createHash('sha256').update(JSON.stringify(metadata.sort()));
  for (const name of paths.sort()) {
    signal.throwIfAborted();
    const { bytes } = await bounded(root, name, Math.min(left, name === 'index.html' ? 4 * MB : 12 * MB));
    left -= bytes.length;
    const stat = await lstat(join(root, name), { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) throw Error();
    hash.update(JSON.stringify([name, stat.ino.toString(), stat.ctimeNs.toString(), bytes.length])).update(bytes);
    sources.set(name, bytes);
  }
  if (!sources.has('index.html')) throw Error();
  return { sources, fingerprint: hash.digest('hex') };
}

const labels: Record<string, string> = {
  布局: '7尺寸双主题横向宽度',
  资源: '图片加载',
  控制台: '控制台',
  播放: '播放暂停信号',
  曲目: '切歌与选中',
  频道: '切台还原',
  音量: '音量',
  静音: '静音恢复',
  搜索: '搜索清空',
  筛选: '收藏筛选',
  收藏: '收藏刷新',
  主题: '切换主题',
  标签页: '标签切换',
  键盘: '键盘抽查',
};

function pageFeedback(checks: Check[], repeat: boolean) {
  const evidence = verificationFeedback(checks);
  // Match only fixed limitations of the host probe. Preserve actual failures
  // separately and never ask for changes just to make a probe work.
  const skipped = (name: string, detail: string) =>
    checks.some((c) => c.state === 'skipped' && c.name === name && c.detail === detail);
  const gaps: string[] = [];
  if (skipped('页面验收 · 播放', unverifiedPlayer)) gaps.push('交互未获核实');
  if (skipped('页面验收 · 频道', uncertainStation)) gaps.push('频道读数未获核实');
  if (!gaps.length) return evidence;
  const next = repeat ? '按要求重复验证。' : '勿为抽查改控件或反复重试。';
  return evidence + '\n' + gaps.join('，') + '。' + next + '必测项按原权限补验，其余标未验。';
}

function pageReport(checks: Check[], errors: string) {
  const passed: string[] = [];
  for (const c of checks) {
    if (c.state !== 'passed') continue;
    if (c.name === '静态入口与本地资源') passed.push('静态引用及经典脚本');
    if (!c.name.startsWith('页面验收 · ')) continue;
    const key = c.name.slice('页面验收 · '.length);
    if (Object.hasOwn(labels, key))
      passed.push(key === '键盘' && c.detail?.startsWith('Tab ') ? '仅Tab焦点' : labels[key]);
  }
  const scope = checks
    .find((c) => c.name === '静态入口与本地资源')
    ?.detail?.split(' · ')
    .filter((line) => /^(?:外链 \d+ 个未访问|模块脚本 \d+ 段未解析|动态引用 \d+ 个未核对)$/u.test(line))
    .slice(0, 3);
  return [
    errors,
    passed.length ? '抽查通过 · ' + passed.join('、') : '',
    scope?.join(' · '),
    '仅限所列抽查，未核实其他行为、听感和美术。',
  ]
    .filter(Boolean)
    .join('\n');
}

// A previous run is explicitly labelled as such. Results can never satisfy
// final acceptance. New bytes, timeout, a failed run, or interrupted observation
// invalidate reuse. An explicit recheck always runs a new set of interactions.
export function createPageSession({
  cwd,
  cache = new SiteCache(),
  check,
  extended,
  repeat,
  summary,
  verify,
  report,
}: Options) {
  const root = canonicalPath(cwd),
    key = projectKey(root);
  const stats: Stats = (summary.livePage ??= { runs: 0, reads: 0, unchanged: 0, failures: 0, incomplete: 0 });
  let prior: { version: string; at: number; text: string; failures: string; reusable: boolean } | undefined;
  let active = false,
    runs = 0,
    requests = 0;
  return async (action: PageAction, signal: AbortSignal) => {
    if (active || ++requests > 16) throw Error();
    active = true;
    const guard = async () => {
      signal.throwIfAborted();
      await verify();
      signal.throwIfAborted();
      assertProject(root, key);
    };
    const onscreen = summary.sleepObserved;
    let checking = false;
    try {
      await guard();
      const snapshot = await freeze(root, signal);
      const version = snapshot.fingerprint;
      const current =
        prior && prior.version === version && performance.now() - prior.at <= 120_000 && !summary.sleepObserved
          ? prior
          : undefined;
      // Permission and candidate validation can yield. Recheck after the
      // final asynchronous guard for cached reads as well as a fresh batch.
      const confirmVersion = async () => {
        await guard();
        if ((await freeze(root, signal)).fingerprint !== version || summary.sleepObserved !== onscreen) throw Error();
        signal.throwIfAborted();
        assertProject(root, key);
      };
      if (!current) prior = undefined;
      const read = action === 'result' || action === 'failures';
      if (read && !current) return '无可用记录。页面可能已变化，需重新检查。';
      if (current && (read || (action === 'check' && current.reusable && !repeat))) {
        await confirmVersion();
        if (performance.now() - current.at > 120_000 || summary.sleepObserved) throw Error();
        stats.reads++;
        if (!read) stats.unchanged++;
        report();
        return '本轮已有抽查，文件未变，未重新执行。' + (action === 'failures' ? current.failures : current.text);
      }
      prior = undefined;
      if (++runs > 4) return '已达到本轮页面抽查上限。按原权限处理剩余必测项，缺证据请标明。';
      await guard();
      const site = staticSite(root, ['index.html'], cache, signal);
      if (!site) throw Error();
      stats.runs++;
      checking = true;
      report();
      const checks = await check({ root, signal, extended, sources: snapshot.sources });
      signal.throwIfAborted();
      if (!checks.length) throw Error();
      await confirmVersion();
      const results = [site, ...checks];
      const failures = pageFeedback(results, repeat);
      const text = pageReport(results, failures);
      const failed = results.some((c) => c.state === 'failed');
      const reusable =
        results.every((c) => c.state === 'passed') &&
        !/外链 \d+ 个未访问|模块脚本 \d+ 段未解析|动态引用 \d+ 个未核对/u.test(site.detail ?? '');
      checking = false;
      if (failed) stats.failures++;
      if (!reusable && !failed) stats.incomplete++;
      prior = { version, at: performance.now(), text, failures, reusable };
      report();
      return text;
    } catch (error) {
      if (checking) {
        stats.incomplete++;
        if (!signal.aborted) report();
      }
      prior = undefined;
      throw error;
    } finally {
      active = false;
    }
  };
}
