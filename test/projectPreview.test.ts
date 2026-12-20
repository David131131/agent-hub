import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  projectPreviews,
  projectMedia,
  pageResources,
  pageUrl,
  isPageOrigin,
} from '../desktop/electron/projectPreview.js';
import { validateIpc } from '../desktop/electron/ipcValidation.js';
import { previewCommand } from '../desktop/src/shared/previews.js';
import { tempDir } from './helpers.js';

function project() {
  const root = realpathSync(tempDir()),
    host = randomUUID();
  const put = (name: string, content = 'test') => writeFileSync(join(root, name), content);
  for (const name of ['renderer', 'renderer/styles', 'node_modules', '.git', 'private.app', 'secrets'])
    mkdirSync(join(root, name));
  put('package.json', JSON.stringify({ devDependencies: { electron: '36' } }));
  put('renderer/index.html', '<h1>渲染</h1><link href="styles/site.css"><script src="app.js"></script>');
  put('renderer/styles/site.css', 'body {color:red}');
  put('renderer/app.js', 'console.log("test")');
  put('renderer/photo 日.png');
  put('renderer/config.json');
  put('renderer/.env');
  put('notes.md');
  put('icons.webp');
  put('video.mp4');
  put('music.mp3');
  put('mesh.obj');
  put('node_modules/demo.html');
  put('.git/page.html');
  put('private.app/index.html');
  put('secrets/photo.png');
  put('outside.js');
  symlinkSync(join(root, 'outside.js'), join(root, 'renderer/linked.js'));
  symlinkSync(join(root, 'renderer'), join(root, 'other'));
  linkSync(join(root, 'icons.webp'), join(root, 'renderer/hard.webp'));
  return { root, host, put };
}
it('finds renderers and media without requiring a delivery or following filesystem links', async () => {
  const { root } = project();
  const result = await projectPreviews(root);
  expect(result.electron).toBe(true);
  expect(result.entries[0].name).toBe('renderer/index.html');
  expect(result.entries.map((e) => e.name).sort()).toEqual([
    'mesh.obj',
    'music.mp3',
    'notes.md',
    'renderer/index.html',
    'renderer/photo 日.png',
    'video.mp4',
  ]);
  expect(new TextDecoder().decode(await projectMedia(root, 'renderer/photo 日.png'))).toBe('test');
  for (const name of [
    'renderer/index.html',
    'other/photo 日.png',
    'renderer/hard.webp',
    '.git/page.html',
    'renderer/config.json',
    'secrets/photo.png',
    '../secret.png',
    '/etc/passwd',
    'node_modules/demo.html',
  ])
    await expect(projectMedia(root, name)).rejects.toThrow();
});
it('freezes the entry and confines all local resources to a page origin and its own folder', async () => {
  const { root, host, put } = project();
  const p = await pageResources(root, 'renderer/index.html', host, false);
  put('renderer/index.html', 'changed after load');
  const html = await p.respond(new Request(p.url));
  expect(html.headers.get('content-type')).toContain('charset=utf-8');
  expect(await html.text()).toContain('渲染');
  expect(html.headers.get('content-security-policy')).toContain("script-src 'none'");
  expect(html.headers.get('content-security-policy')).toContain("connect-src 'none'");
  const fetch = (path: string) => p.respond(new Request(pageUrl(host, path)));
  expect(await (await fetch('styles/site.css')).text()).toContain('color:red');
  expect((await fetch('photo 日.png')).headers.get('content-type')).toBe('image/png');
  for (const path of ['app.js', 'outside.js', '../outside.js', 'config.json', '.env', 'linked.js', 'hard.webp'])
    expect((await fetch(path)).status).toBe(403);
  for (const url of [
    pageUrl('wrong', 'index.html'),
    'file:///tmp/index.html',
    'https://example.org',
    'http://localhost:8081/',
    pageUrl(host + ':123', 'app.js'),
  ]) {
    expect(isPageOrigin(url, host)).toBe(false);
    expect((await p.respond(new Request(url))).status).toBe(403);
  }
});
it('only serves JavaScript for explicit interactive preview, never parent-directory code', async () => {
  const { host, root } = project();
  const p = await pageResources(root, 'renderer/index.html', host, true);
  const get = (file: string) => p.respond(new Request(pageUrl(host, file)));
  expect((await get('app.js')).headers.get('content-type')).toContain('text/javascript');
  for (const file of ['linked.js', '../outside.js', 'config.json', 'hard.webp', '/outside.js'])
    expect((await get(file)).status).toBe(403);
  expect((await p.respond(new Request(p.url, { method: 'POST' }))).status).toBe(403);
});
it('recognizes local preview commands without swallowing actual requests', () => {
  for (const input of ['/preview', '预览', '预览一下', '给我看看效果', '请预览当前项目', '预览一下这个页面！'])
    expect(previewCommand(input)).toBe(true);
  for (const input of [
    '帮我生成一张图片',
    '预览一下并修复',
    '/preview build',
    '告诉我为什么不能预览',
    '请设计预览功能',
  ])
    expect(previewCommand(input)).toBe(false);
});
it('rejects untrusted window options, freeform URLs, invalid run IDs and bad view bounds', () => {
  const req = {
    dir: '/project',
    name: 'index.html',
    token: randomUUID(),
    bounds: { x: 12, y: 20, width: 400, height: 300 },
    interactive: false,
  };
  expect(() => validateIpc('hub:openPage', [req])).not.toThrow();
  for (const bad of [
    { preload: 'a' },
    { url: 'https://example.org' },
    { runId: '../run' },
    { interactive: 1 },
    { bounds: { ...req.bounds, width: Infinity } },
    { token: 'no' },
  ])
    expect(() => validateIpc('hub:openPage', [{ ...req, ...bad }])).toThrow();
});
