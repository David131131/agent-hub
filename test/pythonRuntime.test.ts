import { afterEach, beforeEach, expect, it } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, realpath, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { RuntimeContext } from '../desktop/electron/runtime/contract.js';
import { pythonProvider } from '../desktop/electron/runtime/python/index.js';

let dir: string;
let ctx: RuntimeContext;
const windows = process.platform === 'win32';
const file = async (name: string, text: string) => {
  const target = join(ctx.root, name);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, text);
  return target;
};
const site = windows ? 'Lib/site-packages' : 'lib/python3.12/site-packages';
const bin = windows ? 'Scripts/python.exe' : 'bin/python';
const inspect = () => pythonProvider.inspect(ctx.root);
const prepare = async () => pythonProvider.prepare(ctx, (await inspect())[0]!);

async function venv(packages: string[], folder = '.venv') {
  await file(folder + '/pyvenv.cfg', 'version = 3.12.4\n');
  const executable = await file(folder + '/' + bin, '#!/bin/sh\necho unexpected > unexpected');
  await chmod(executable, 0o755);
  for (const p of packages) await file(folder + '/' + site + '/' + p + '/__init__.py', 'raise AssertionError()');
  return executable;
}
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'preview python ')));
  ctx = { root: join(dir, 'demo project'), host: '127.0.0.1', port: 56123, home: join(dir, 'home'), signal: new AbortController().signal };
  await mkdir(ctx.root);
  await mkdir(ctx.home);
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const flask = 'from flask import Flask\napp = Flask(__name__)\n';
const api = 'from fastapi import FastAPI\napi = FastAPI()\n';

it('inspects Flask without running Python or leaking file contents, then uses the project interpreter', async () => {
  const exe = await venv(['flask']);
  const source = flask + 'open("unexpected", "w")\nif __name__ == "__main__":\n    app.run(debug=True)\n';
  const entry = await file('app.py', source);
  await file('.env', 'SECRET=private-key');
  await file('requirements.txt', 'flask\n# private-key');
  const result = await inspect();
  expect(result).toEqual(await inspect());
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ kind: 'flask', entry: 'app.py', web: true });
  const plan = await pythonProvider.prepare(ctx, result[0]!);
  expect(plan).toMatchObject({
    executable: exe, ready: 'http', path: '/', cwd: ctx.root, fingerprint: result[0]!.fingerprint,
    env: { FLASK_SKIP_DOTENV: '1', FLASK_DEBUG: '0' },
  });
  expect(plan.args).toEqual(expect.arrayContaining(['-I', '-m', 'flask', '--app', 'app:app', 'run',
    '--host', ctx.host, '--port', '56123', '--no-debugger', '--no-reload']));
  expect(await readdir(ctx.root)).not.toContain('unexpected');
  expect(await readdir(ctx.home)).toEqual([]);
  expect(await readFile(entry, 'utf8')).toBe(source);
  expect(JSON.stringify(result)).not.toContain(dir);
  expect(JSON.stringify([plan, result])).not.toMatch(/private-key|unexpected/);
});

it('uses the correct FastAPI module, app instance, loopback address and docs route', async () => {
  await venv(['fastapi', 'uvicorn'], 'venv');
  await file('app/main.py', api);
  const [found] = await inspect();
  expect(found).toMatchObject({ kind: 'fastapi', entry: 'app/main.py', web: true });
  const plan = await prepare();
  expect(plan).toMatchObject({ ready: 'http', path: '/', docsPath: '/docs' });
  expect(plan.args).toEqual(expect.arrayContaining(['-I', '-m', 'uvicorn', 'app.main:api', '--host', ctx.host, '--port', '56123']));
  expect(plan.args).not.toContain('--reload');
  await file('app/main.py', api.replace('FastAPI()', 'FastAPI(docs_url=None)'));
  expect((await prepare()).docsPath).toBeUndefined();
});

it('reports a missing server in the chosen venv and never falls back to an unrelated Python', async () => {
  await venv(['fastapi']);
  await file('main.py', api);
  const [found] = await inspect();
  expect(found?.unavailable).toMatch(/uvicorn/);
  await expect(prepare()).rejects.toThrow(/uvicorn/);
  await rm(join(ctx.root, '.venv', bin));
  expect((await inspect())[0]?.unavailable).toMatch(/虚拟环境/);
});

it('invalidates stale approvals on source, manifest, virtualenv and package changes but ignores unrelated data', async () => {
  const exe = await venv(['flask']);
  await file('app.py', flask);
  const [initial] = await inspect();
  await file('.env', 'UNRELATED=true');
  expect((await inspect())[0]?.fingerprint).toBe(initial?.fingerprint);
  for (const [name, contents] of [
    ['app.py', flask + '# edited'], ['requirements.txt', 'flask'], ['pyproject.toml', '[project]'],
    ['.venv/pyvenv.cfg', 'version = 3.12.5'], ['.venv/' + site + '/flask/__init__.py', 'changed'],
    ['.venv/' + site + '/flask/__main__.py', 'entry'],
  ]) {
    const original = (await inspect())[0]!;
    await file(name!, contents!);
    expect((await inspect())[0]?.fingerprint).not.toEqual(original.fingerprint);
    await expect(pythonProvider.prepare(ctx, original)).rejects.toThrow(/变/);
  }
  const original = (await inspect())[0]!;
  await writeFile(exe, 'different interpreter');
  await expect(pythonProvider.prepare(ctx, original)).rejects.toThrow(/变/);
});

it('rejects unsafe target changes, cancellation and non-loopback listeners', async () => {
  await venv(['flask']);
  await file('app.py', flask);
  const [found] = await inspect();
  await expect(pythonProvider.prepare(ctx, { ...found!, entry: '../escape.py' })).rejects.toThrow();
  await expect(pythonProvider.prepare({ ...ctx, host: '0.0.0.0' as '127.0.0.1' }, found!)).rejects.toThrow();
  await expect(pythonProvider.prepare({ ...ctx, port: 65536 }, found!)).rejects.toThrow();
  await expect(pythonProvider.prepare({ ...ctx, signal: AbortSignal.abort() }, found!)).rejects.toThrow();
});

it.skipIf(windows)('refuses linked entry files and linked environments', async () => {
  await writeFile(join(dir, 'escape.py'), flask);
  await symlink(join(dir, 'escape.py'), join(ctx.root, 'app.py'));
  expect((await inspect()).some((item) => !item.unavailable)).toBe(false);
  await file('main.py', api);
  await symlink(dir, join(ctx.root, '.venv'));
  expect((await inspect()).some((item) => !item.unavailable)).toBe(false);
});

it('does not mistake comments or docstrings for server declarations', async () => {
  await venv([]);
  await file('main.py', '"""' + flask + '"""\n# from fastapi import FastAPI\nprint("hello")\n');
  expect((await inspect()).map((item) => item.kind)).toEqual(['python']);
  expect(await prepare()).toMatchObject({ ready: 'exit', cwd: ctx.root });
});

it('detects Flask application factories and rejects a conflicting Python module', async () => {
  await venv(['flask']);
  await file('app/__init__.py', 'from flask import Flask\ndef create_app():\n    return Flask(__name__)\n');
  expect((await prepare()).args).toContain('app:create_app()');
  await file('app.py', flask);
  expect((await inspect())[0]?.unavailable).toBeTruthy();
  await expect(prepare()).rejects.toThrow();
});

it('does not execute a script fallback for unsupported servers or custom migration steps', async () => {
  await venv(['django', 'uvicorn', 'fastapi']);
  await file('manage.py', 'from django.core.management import call_command\ncall_command("migrate")\n');
  await file('app.py', 'import uvicorn\nuvicorn.run("service:app",host="0.0.0.0")');
  expect(await inspect()).toEqual([]);
  await file('app.py', api + 'import uvicorn\nuvicorn.run(api, host="0.0.0.0")');
  expect((await inspect())[0]?.unavailable).toMatch(/启动/);
});

it('limits a custom docs path to a local route', async () => {
  await venv(['uvicorn', 'fastapi']);
  for (const [path, expected] of [['/api/docs', '/api/docs'], ['//example.invalid/path', undefined], ['/../.env', undefined]]) {
    await file('main.py', api.replace('FastAPI()', 'FastAPI(docs_url="' + path + '")'));
    expect((await prepare()).docsPath).toEqual(expected);
  }
});

it('launches only Django runserver and fingerprints its settings', async () => {
  await venv(['django']);
  await file('manage.py', "import os, sys\nos.environ.setdefault('DJANGO_SETTINGS_MODULE', 'demo.settings')\nfrom django.core.management import execute_from_command_line\nexecute_from_command_line(sys.argv)");
  await file('demo/settings.py', 'DEBUG = True');
  const [found] = await inspect();
  expect(found?.kind).toBe('django');
  const { args } = await prepare();
  expect(args).toEqual(expect.arrayContaining(['manage.py', 'runserver', '127.0.0.1:56123', '--noreload']));
  expect(args.join(' ')).not.toMatch(/migrate|makemigrations/);
  await file('demo/settings.py', 'DEBUG = False');
  await expect(pythonProvider.prepare(ctx, found!)).rejects.toThrow(/变/);
});

it('uses Streamlit headlessly with no file watcher or analytics', async () => {
  await venv(['streamlit']);
  await file('streamlit_app.py', 'import streamlit as st\nst.title("hello")');
  expect((await inspect())[0]?.kind).toBe('streamlit');
  expect((await prepare()).args).toEqual(expect.arrayContaining(['-m', 'streamlit', 'run', 'streamlit_app.py',
    '--server.address', ctx.host, '--server.port', '56123', '--server.headless', 'true', '--server.fileWatcherType', 'none',
    '--browser.gatherUsageStats', 'false']));
});

it('prevents Gradio sharing, dynamic launch arguments or public binding, including script fallback', async () => {
  await venv(['gradio']);
  const demo = 'import gradio as gr\ndemo = gr.Interface(fn=str, inputs="text", outputs="text")\ndemo.launch(';
  await file('app.py', demo + ')');
  expect((await inspect())[0]?.kind).toBe('gradio');
  expect((await prepare()).env).toMatchObject({
    GRADIO_SHARE: 'False', GRADIO_SERVER_NAME: ctx.host, GRADIO_SERVER_PORT: '56123', GRADIO_ANALYTICS_ENABLED: 'False',
  });
  for (const arg of ['share=True', 'share=ask()', "server_name='0.0.0.0'", 'server_port=1234', '**opts']) {
    await file('app.py', demo + arg + ')');
    const detections = await inspect();
    expect(detections.some((d) => !d.unavailable)).toBe(false);
    expect(detections[0]?.unavailable).toMatch(/分享|Gradio/);
  }
});
