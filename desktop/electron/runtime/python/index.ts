import { createHash } from 'node:crypto';
import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RuntimeDetection } from '../../../src/shared/runtime.js';
import type { RuntimeContext, RuntimeLaunchPlan, RuntimeProvider } from '../contract.js';
import { entries, frameworks, type Entry } from './entries.js';
import { environment } from './environment.js';

async function discover(dir: string) {
  const root = await realpath(dir);
  const sources = await entries(root);
  if (!sources.length) return [];
  const needed = [...new Set(sources.flatMap((s) => frameworks[s.kind].packages))];
  const py = await environment(root, needed).catch(() => ({
    executable: '', label: 'Python 3', packages: new Map<string, string>(), stamp: '',
    unavailable: '无法读取 Python 运行环境，请检查解释器和依赖后重新检测。',
  }));
  return sources.map((source) => {
    const { kind, name } = source;
    const { packages, title } = frameworks[kind];
    const missing = packages.filter((p) => !py.packages.has(p));
    const unavailable = source.unavailable ?? py.unavailable ?? (missing.length
      ? py.label + ' 中未检测到 ' + missing.join('、') + '。请在终端核对依赖，手动准备好环境后重新检测。'
      : undefined);
    const fingerprint = createHash('sha256').update(JSON.stringify([
      kind, name, source.signature, source.target, py.stamp, packages.map((p) => py.packages.get(p)), unavailable,
    ])).digest('hex');
    const detection: RuntimeDetection = {
      kind, title, entry: name, web: kind !== 'python', fingerprint, unavailable,
      details: [py.label, kind === 'python' ? '运行脚本并显示输出' : '仅在 127.0.0.1 启动预览'],
    };
    return { detection, source, executable: py.executable };
  });
}

// Executed only by the manager after confirmation. Pass explicit launch options
// even on Gradio releases where the environment only sets a default port range.
const gradioRunner = [
  'import os, runpy, sys',
  'import gradio as gr',
  'def local_launch(original):',
  '    def launch(self, *, share=False):',
  '        if share is not False: raise ValueError("Only local Gradio previews are supported")',
  '        return original(self, server_name="127.0.0.1", server_port=int(os.environ["GRADIO_SERVER_PORT"]), share=False, inbrowser=False)',
  '    return launch',
  'gr.Blocks.launch = local_launch(gr.Blocks.launch)',
  'sys.path.insert(0, os.getcwd())',
  'runpy.run_path(sys.argv[1], run_name="__main__")',
].join('\n');

async function launch(ctx: RuntimeContext, source: Entry): Promise<Omit<RuntimeLaunchPlan, 'cwd' | 'executable' | 'fingerprint'>> {
  const port = String(ctx.port);
  const isolated = ['-I', '-B', '-u'];
  // Django and plain scripts need to import sibling files. Disable PYTHON*
  // overrides, user site packages and bytecode writes without hiding the script directory.
  const script = ['-E', '-s', '-B', '-u', source.name];
  const http = { ready: 'http' as const, path: '/' };
  switch (source.kind) {
    case 'flask':
      return {
        ...http,
        args: [...isolated, '-m', 'flask', '--app', source.target!, 'run',
          '--host', ctx.host, '--port', port, '--no-debugger', '--no-reload'],
        env: { FLASK_SKIP_DOTENV: '1', FLASK_DEBUG: '0' },
      };
    case 'fastapi':
      return {
        ...http, docsPath: source.docsPath,
        args: [...isolated, '-m', 'uvicorn', source.target!, '--app-dir', '.', '--host', ctx.host, '--port', port, '--workers', '1'],
      };
    case 'django':
      return { ...http, args: [...script, 'runserver', ctx.host + ':' + port, '--noreload'] };
    case 'streamlit':
      return {
        ...http,
        args: [...isolated, '-m', 'streamlit', 'run', source.name, '--server.address', ctx.host,
          '--server.port', port, '--server.headless', 'true', '--server.fileWatcherType', 'none',
          '--browser.gatherUsageStats', 'false'],
      };
    case 'gradio': {
      const runner = join(ctx.home, 'agent_hub_gradio.py');
      await writeFile(runner, gradioRunner, { flag: 'wx', mode: 0o600, signal: ctx.signal });
      return {
        ...http, args: [...isolated, runner, source.name],
        env: { GRADIO_SERVER_NAME: ctx.host, GRADIO_SERVER_PORT: port, GRADIO_SHARE: 'False', GRADIO_ANALYTICS_ENABLED: 'False' },
        timeoutMs: 60_000,
      };
    }
    case 'python':
      return { ready: 'exit', args: script };
  }
}

export const pythonProvider: RuntimeProvider = {
  async inspect(root) {
    return (await discover(root)).map(({ detection }) => detection);
  },
  async prepare(ctx, detection) {
    ctx.signal.throwIfAborted();
    const found = (await discover(ctx.root)).find(({ detection: d }) =>
      d.kind === detection.kind && d.entry === detection.entry && d.fingerprint === detection.fingerprint);
    ctx.signal.throwIfAborted();
    if (!found) throw Error('Python 项目或运行环境已变化，请重新检测。');
    if (found.detection.unavailable) throw Error(found.detection.unavailable);
    if (found.detection.web && (ctx.host !== '127.0.0.1' || !Number.isInteger(ctx.port) || ctx.port < 1 || ctx.port > 65535))
      throw Error('Python 预览需要有效的本机回环地址和端口。');
    return {
      executable: found.executable, cwd: ctx.root, fingerprint: found.detection.fingerprint,
      ...await launch(ctx, found.source),
    };
  },
};
