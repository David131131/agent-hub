import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, opendir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertProject, projectKey } from '../../src/core/projectIdentity.js';

// A preview server may generate configuration files, caches or databases even before
// it serves the first request. Never point it at a pending review checkout.
export async function trialCopy(source: string, signal: AbortSignal) {
  const key = projectKey(source);
  const folder = await mkdtemp(join(await realpath(tmpdir()), 'agent-hub-trial-'));
  const target = join(folder, 'project');
  const release = () => rm(folder, { recursive: true, force: true, maxRetries: 3 });
  let bytes = 0,
    count = 0;
  async function visit(src: string, dest: string, depth: number) {
    signal.throwIfAborted();
    if (depth > 40 || (await realpath(src)) !== src) throw new Error('候选目录路径已改变或嵌套太深。');
    await mkdir(dest, { mode: 0o700 });
    for await (const entry of await opendir(src)) {
      signal.throwIfAborted();
      if (++count > 60000) throw new Error('候选版本文件过多，请先审阅后在项目中运行。');
      const name = entry.name;
      if (
        /^(?:\.(?:git|env(?:\..*)?|npmrc|pypirc|netrc|cache|next|vite|agent-hub.*)|__pycache__|credentials?|secrets?|id_rsa|id_ed25519|id_ecdsa|id_dsa|auth\.json|\.ssh|\.aws|\.gnupg|\.docker|\.kube|\.git-credentials|\.yarnrc|\.pypirc|\.pgpass)(?:\..*)?$/i.test(
          name,
        ) ||
        /\.(?:pfx|key|pem|p12|kdbx|keystore|p8|der|crt|ovpn|mobileprovision|log|(?:sqlite3?|db)(?:-(?:wal|shm|journal))?)$/i.test(
          name,
        ) ||
        (/(?:^|[._-])(?:credentials?|passwords?|passwd|secrets?|private[-_]?key|api[-_]?keys?|service[-_]?account|cookies?|kubeconfig|dotenv|env)(?:[._-]|$)/i.test(
          name,
        ) &&
          !/\.(?:m?[jt]sx?|cjs|py)$/i.test(name))
      )
        continue;
      const from = join(src, name),
        to = join(dest, name);
      const st = await lstat(from);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        await visit(from, to, depth + 1);
        continue;
      }
      if (!st.isFile() || st.nlink !== 1) continue;
      bytes += st.size;
      if (bytes > 1024 ** 3) throw new Error('候选版本超过 1 GB，请先审阅后在项目中运行。');
      if ((await realpath(from)) !== from) throw new Error('候选文件位置已变化。');
      await copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      const now = await lstat(from);
      if (
        !now.isFile() ||
        now.ino !== st.ino ||
        now.dev !== st.dev ||
        now.ctimeMs !== st.ctimeMs ||
        (await realpath(from)) !== from
      )
        throw new Error('候选文件已变化，请刷新。');
      await chmod(to, st.mode & 0o111 ? 0o700 : 0o600);
    }
  }
  try {
    await visit(source, target, 0);
    assertProject(source, key);
    signal.throwIfAborted();
    return { target, release };
  } catch (err) {
    await release().catch(() => {});
    throw err;
  }
}
