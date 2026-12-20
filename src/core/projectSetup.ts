import { runCommand } from './exec.js';

export async function gitAvailable(): Promise<boolean> {
  const result = await runCommand('git', ['--version'], { timeoutMs: 5000 });
  return !result.timedOut && result.exitCode === 0 && /^git version /i.test(result.stdout);
}

/** Can only be raised for a brand new directory we created during this call. */
export class ProjectSetupError extends Error {
  constructor(
    readonly createdDir: string,
    cause: unknown,
  ) {
    super('Git 初始化未完成。文件已保留在 ' + createdDir + '，可继续使用这个目录。', { cause });
  }
}
