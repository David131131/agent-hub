import { expect, it, afterEach, vi } from 'vitest';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { previewFile } from '../desktop/electron/preview.js';
import { tempDir } from './helpers.js';
afterEach(() => vi.unstubAllEnvs());

function setup(files: string[]) {
  const home = tempDir(),
    cwd = tempDir(),
    id = '20260102-123456-abcd';
  vi.stubEnv('AGENT_HUB_HOME', home);
  const root = join(home, 'runs', id);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'plan.json'), JSON.stringify({ cwd }));
  writeFileSync(
    join(root, 'result.json'),
    JSON.stringify({ runId: id, delivery: { published: true, verification: { files } } }),
  );
  return { cwd, id };
}
it('previews actual delivered pages with local CSS and images but no remote or escaped resources', async () => {
  const { cwd, id } = setup(['index.html', 'style.css', 'photo.png']);
  writeFileSync(
    join(cwd, 'index.html'),
    '<link href="style.css"><link href="other.css"><img src="other.jpg"><img src="photo.png"><img src="https://example.org/photo.png"><img src="../photo.png">',
  );
  writeFileSync(join(cwd, 'style.css'), 'body{color:blue}');
  writeFileSync(join(cwd, 'photo.png'), 'stub');
  writeFileSync(join(cwd, 'other.css'), 'body{color:red}');
  writeFileSync(join(cwd, 'other.jpg'), 'private');
  const result = await previewFile(id, 'index.html');
  expect(result.resources).toEqual({ 'style.css': 'body{color:blue}', 'photo.png': 'data:image/png;base64,c3R1Yg==' });
  await expect(previewFile(id, 'other.css')).rejects.toThrow('已交付');
});
it('rejects symlinks, dotfiles, traversal and invalid run IDs', async () => {
  const { cwd, id } = setup(['page.md', '.env', '../other.md', 'binary.md']);
  const dir = tempDir();
  writeFileSync(join(dir, 'other.md'), 'outside');
  symlinkSync(join(dir, 'other.md'), join(cwd, 'page.md'));
  writeFileSync(join(cwd, '.env'), 'x');
  writeFileSync(join(cwd, 'binary.md'), '\0');
  for (const name of ['page.md', '.env', '../other.md', 'binary.md'])
    await expect(previewFile(id, name)).rejects.toThrow();
  await expect(previewFile('../' + id, 'page.md')).rejects.toThrow();
});
