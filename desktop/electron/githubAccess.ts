import { homedir } from 'node:os';
import { runCommand } from '../../src/core/exec.js';
import { branchRef, headSha } from '../../src/core/git.js';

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
export async function verifyGitHub(dir: string, repo: string | undefined, signal: AbortSignal) {
  const api = async (path: string, filter: string) => {
    const r = await runCommand('gh', ['api', '--hostname', 'github.com', path, '--jq', filter], {
      cwd: homedir(),
      signal,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
      timeoutMs: 15000,
      maxOutputChars: 512,
    });
    signal.throwIfAborted();
    if (r.spawnError) throw new Error('未找到 GitHub CLI。请安装 gh，或手动完成后选择跳过推送。');
    return r.exitCode === 0 ? r.stdout.trim() : undefined;
  };
  const login = await api('user', '.login');
  if (!login || !/^[-\w]+$/.test(login)) throw new Error('暂时无法验证 GitHub 登录。请检查网络或完成 gh 登录后重试。');
  if (!repo) return { login, detail: '未识别唯一的 GitHub 推送地址，只验证了账号。请先核对目标和 Git 凭据。' };
  if (githubRepo('https://github.com/' + repo) !== repo || (await origin(dir, signal)) !== repo)
    throw new Error('项目的推送地址已改变。请先核对仓库。');
  if ((await api('repos/' + repo, '.permissions.push')) !== 'true')
    throw new Error('账号 ' + login + ' 未通过 ' + repo + ' 的写入权限检查。可切换账号或检查组织授权。');
  const ref = (await branchRef(dir)).replace(/^refs\/heads\//, '');
  const head = await headSha(dir);
  let detail = '已核实仓库写入权限。继续前仍需检查目标分支和 Git 凭据。';
  if (head && /^[\w.-]+(?:\/[\w.-]+)*$/.test(ref) && !ref.includes('..')) {
    const sha = await api('repos/' + repo + '/commits/' + encodeURIComponent(ref), '.sha');
    if (sha === head) detail = '原项目 ' + ref + ' 和远程同名分支提交一致，不要重复推送相同提交。';
  }
  return { login, detail };
}
