import { app, session } from 'electron';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

// The cold-start runner owns its disposable profile across two launches.
// Standalone smoke tests create and clean up their own profile.
export function isolatedDesktop({ profile, restarted = false, review = true, language = 'zh-CN' } = {}) {
  const parent = realpathSync(tmpdir());
  const home = profile ? realpathSync(profile) : mkdtempSync(join(parent, 'hub-smoke-'));
  if (profile && (dirname(home) !== parent || !/^hub-restart-[\w-]{6}$/.test(basename(home)))) {
    throw Error('Expected a temporary test profile');
  }
  const data = join(home, 'data');
  const projectsDir = join(home, 'projects');
  if (!restarted) mkdirSync(data);
  for (const key of Object.keys(process.env)) {
    if (!['PATH', 'TMPDIR', 'LANG', 'LC_ALL'].includes(key)) delete process.env[key];
  }
  Object.assign(process.env, {
    HOME: home,
    AGENT_HUB_HOME: data,
    npm_config_offline: 'true',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_COMMITTER_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  });
  app.setPath('home', home);
  app.setPath('userData', home);
  if (!restarted && language) writeFileSync(join(home, 'desktop-settings.json'), JSON.stringify({language}));
  app.commandLine.appendSwitch('disable-background-networking');
  // Direct smoke runs own their profile only until quit. Do not leave Dawn
  // writing its disk cache while that same process is removing the directory.
  if (!profile) app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
  app.on('ready', () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, cb) =>
      cb({ cancel: true }),
    );
  });
  globalThis.fetch = async () => {
    throw Error('no network in startup tests');
  };
  const agents = Object.fromEntries(
    ['claude', 'codex', 'gemini', 'kimi', 'dsh'].map((id) => [id, { bin: join(home, id) }]),
  );
  if (!restarted) writeFileSync(join(data, 'config.json'), JSON.stringify({ agents, projectsDir, review }));
  // Chromium can flush a final cache file while standalone smoke tests exit.
  // The Node wrappers wait for Electron to exit before deleting their profile.
  if (!profile) app.once('quit', () => {
    try {
      rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      // Fail the command instead of showing Electron's blocking error dialog.
      console.error('Could not clean up the smoke test profile', error);
      process.exit(1);
    }
  });
  return { agents, projectsDir, data };
}
