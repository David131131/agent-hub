import { homedir } from 'node:os';
import { runCommand } from '../../src/core/exec.js';
import { branchRef, headSha } from '../../src/core/git.js';

export class GitHubCheckError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = true,
  ) {
    super(message);
  }
}

export function githubRepo(remote: string) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)\/?$/i.exec(
    remote.trim(),
  );
  const repo = match?.[1].replace(/\.git$/i, '');
  return repo && !/\/(?:\.|\.\.|)$/.test(repo) ? repo : undefined;
}
export async function origin(dir: string, signal: AbortSignal) {
  const r = await runCommand('git', ['remote', 'get-url', '--push', '--all', 'origin'], {
    cwd: dir,
    timeoutMs: 5000,
    signal,
  });
  signal.throwIfAborted();
  return r.exitCode === 0 ? githubRepo(r.stdout) : undefined;
}

// Do not run shell text, navigate to URLs supplied by a model or read tokens.
// Limit responses to an account name, permission bit and (when available) commit id.
export async function checkoutIdentity(dir: string) {
  const [ref, head] = await Promise.all([branchRef(dir), headSha(dir)]);
  return head && ref ? ref + '@' + head : undefined;
}
export async function verifyGitHub(
  dir: string,
  repo: string | undefined,
  signal: AbortSignal,
  expectedCheckout?: string,
) {
  const api = async (path: string, filter: string) => {
    const r = await runCommand('gh', ['api', '--hostname', 'github.com', path, '--jq', filter], {
      cwd: homedir(),
      signal,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
      timeoutMs: 15000,
      maxOutputChars: 512,
    });
    signal.throwIfAborted();
    if (r.spawnError)
      throw new GitHubCheckError('missing_cli', '未找到 GitHub CLI。请安装 gh，或手动完成后选择跳过推送。', false);
    if (r.exitCode !== 0 && !path.includes('/commits/')) {
      if (r.timedOut || /network|timeout|could not resolve|connection|dial tcp|HTTP 5\d\d/i.test(r.stderr))
        throw new GitHubCheckError('network', '网络暂时不可用，请检查连接后重试。');
      if (/rate limit|HTTP 429/i.test(r.stderr))
        throw new GitHubCheckError('rate_limit', 'GitHub 请求受限，请稍后手动重试。', false);
    }
    return r.exitCode === 0 ? r.stdout.trim() : undefined;
  };
  const login = await api('user', '.login');
  if (!login || !/^[-\w]+$/.test(login))
    throw new GitHubCheckError('authentication', '暂时无法验证 GitHub 登录。请检查网络或完成 gh 登录后重试。');
  if (!repo) return { login, detail: '未识别唯一的 GitHub 推送地址，只验证了账号。请先核对目标和 Git 凭据。' };
  if (githubRepo('https://github.com/' + repo) !== repo || (await origin(dir, signal)) !== repo)
    throw new GitHubCheckError('remote_changed', '项目的推送地址已改变。请先核对仓库。', false);
  if ((await api('repos/' + repo, '.permissions.push')) !== 'true')
    throw new GitHubCheckError(
      'permission',
      '账号 ' + login + ' 未通过 ' + repo + ' 的写入权限检查。可切换账号或检查组织授权。',
    );
  const ref = (await branchRef(dir)).replace(/^refs\/heads\//, '');
  const head = await headSha(dir);
  let detail = '已核实仓库写入权限。继续前仍需检查目标分支和 Git 凭据。';
  if (head && /^[\w.-]+(?:\/[\w.-]+)*$/.test(ref) && !ref.includes('..')) {
    const sha = await api('repos/' + repo + '/commits/' + encodeURIComponent(ref), '.sha');
    if (sha === head) detail = '原项目 ' + ref + ' 和远程同名分支提交一致，不要重复推送相同提交。';
  }
  if ((await origin(dir, signal)) !== repo)
    throw new GitHubCheckError('remote_changed', '项目的推送地址已改变。请先核对仓库。', false);
  if ((await api('user', '.login')) !== login)
    throw new GitHubCheckError('account_changed', '登录账号发生变化，请手动重新核对。', false);
  if (expectedCheckout && (await checkoutIdentity(dir)) !== expectedCheckout)
    throw new GitHubCheckError('checkout_changed', '当前分支或提交已改变。请先检查本地改动，改用手动验证。', false);
  return { login, detail };
}
