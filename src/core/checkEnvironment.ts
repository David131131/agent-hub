// Project checks run as the local user. Only pass variables required to find
// toolchains and temporary directories, never the parent's entire environment.
export function checkEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { CI: 'true', NO_COLOR: '1' };
  for (const key of [
    'PATH',
    'Path',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'TMPDIR',
    'TEMP',
    'TMP',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TZ',
    'USERPROFILE',
    'SystemRoot',
    'SYSTEMROOT',
    'COMSPEC',
    'PATHEXT',
    'LOCALAPPDATA',
    'APPDATA',
    'JAVA_HOME',
    'GOPATH',
    'CARGO_HOME',
    'RUSTUP_HOME',
    'VIRTUAL_ENV',
    'DEVELOPER_DIR',
  ]) {
    if (env[key] !== undefined) result[key] = env[key];
  }
  return result;
}
