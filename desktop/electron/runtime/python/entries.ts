import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { bounded } from '../../preview.js';
import { stamp } from './environment.js';

export const frameworks = {
  flask: { title: 'Flask', packages: ['flask'] },
  fastapi: { title: 'FastAPI', packages: ['fastapi', 'uvicorn'] },
  django: { title: 'Django', packages: ['django'] },
  streamlit: { title: 'Streamlit', packages: ['streamlit'] },
  gradio: { title: 'Gradio', packages: ['gradio'] },
  python: { title: 'Python 脚本', packages: [] },
};
export type Kind = keyof typeof frameworks;
interface Match {
  kind: Kind;
  target?: string;
  docsPath?: string;
  settings?: string;
  unavailable?: string;
}
export type Entry = Match & { name: string; signature: string };

const files = [
  'manage.py', 'streamlit_app.py', 'app.py', 'main.py', 'server.py', 'api.py', 'demo.py', 'run.py', 'script.py',
  'flask_app.py', 'fastapi_app.py', 'gradio_app.py', 'hello.py',
  'app/__init__.py', 'app/main.py', 'api/main.py', 'src/main.py', 'backend/main.py', 'backend/app.py',
];

// Blank comments and replace Python strings with opaque indices. Do not treat
// docstrings, examples or an HTML template as a launch instruction.
function scan(text: string) {
  const strings: string[] = [];
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c !== '#' && c !== "'" && c !== '"') continue;
    parts.push(text.slice(start, i));
    if (c === '#') {
      const newline = text.indexOf('\n', i);
      i = newline < 0 ? text.length : newline - 1;
    } else {
      const quote = text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      const value = i + quote.length;
      i = value;
      while (i < text.length && !text.startsWith(quote, i)) {
        i += text[i] === '\\' ? 2 : 1;
      }
      parts.push('~' + (strings.push(text.slice(value, i)) - 1) + '~');
      i += quote.length - 1;
    }
    start = i + 1;
  }
  parts.push(text.slice(start));
  return { code: parts.join(''), strings };
}

function match(name: string, text: string): Match | undefined {
  const { code, strings } = scan(text);
  const imports = (module: string) => new RegExp('\\b(?:from|import)\\s+' + module + '\\b').test(code);
  if (name === 'manage.py') {
    if (!imports('django') || !/\bexecute_from_command_line\s*\(\s*sys\.argv\s*\)/.test(code)) return;
    const pair = /setdefault\s*\(\s*~(\d+)~\s*,\s*~(\d+)~/.exec(code);
    const settings = pair && strings[Number(pair[1])] === 'DJANGO_SETTINGS_MODULE' && strings[Number(pair[2])];
    if (!settings || !/^[a-zA-Z_]\w*\.settings$/.test(settings) || /\b(?:call_command|migrate|makemigrations)\b/.test(code))
      return { kind: 'django', unavailable: '仅支持标准 Django manage.py 和项目 settings.py，不会自动迁移数据库。' };
    return { kind: 'django', settings: settings.split('.')[0] };
  }

  if (imports('gradio')) {
    const launches = code.match(/\.\s*launch\s*\(/g);
    const safe = launches?.length === 1 &&
      /\.\s*launch\s*\(\s*(?:share\s*=\s*False\s*,?\s*)?\)/.test(code) &&
      !/\b(?:environ|putenv|mount_gradio_app|uvicorn)\b/.test(code);
    return safe ? { kind: 'gradio' } : {
      kind: 'gradio', unavailable: '仅支持 Gradio 的 launch() 或 launch(share=False)，不允许公网分享或自定义监听地址。',
    };
  }
  if (imports('streamlit')) {
    if (!/\b(?:streamlit|st)\.\w+\s*\(/.test(code)) return;
    return { kind: 'streamlit' };
  }
  for (const kind of ['flask', 'fastapi'] as const) {
    if (!imports(kind)) continue;
    const type = frameworks[kind].title;
    const assignment = new RegExp('^([A-Za-z_]\\w*)[ \\t]*(?::[ \\t\\w.]+)?=[ \\t]*(?:\\w+\\.)?' + type + '\\s*\\(', 'm').exec(code);
    const factory = kind === 'flask' && /^def\s+create_app\s*\(\s*\)\s*(?:->\s*Flask\s*)?:/m.test(code) &&
      /\bFlask\s*\(/.test(code);
    if (!assignment && !factory) return;
    const module = name.replace(/(?:\/__init__)?\.py$/, '').replaceAll('/', '.');
    const target = module + ':' + (assignment ? assignment[1] : 'create_app()');
    if (/^\w+\s*\.\s*run\s*\(/m.test(code))
      return { kind, unavailable: '请把直接启动服务的代码放在 if __name__ == "__main__" 保护内。' };
    if (kind === 'flask') return { kind, target };
    const docs = /\bdocs_url\s*=\s*(?:~(\d+)~)?/.exec(code);
    const route = docs ? strings[Number(docs[1])] : '/docs';
    const docsPath = route && route.length <= 160 && /^\/[\w-]+(?:\/[\w-]+)*\/?$/.test(route) ? route : undefined;
    return { kind, target, docsPath };
  }

  if (name.includes('/') || !code.trim() || /\b(?:uvicorn|flask|fastapi|django|streamlit|gradio|socket|http\.server|runserver|launch)\b/.test(code)) return;
  return { kind: 'python' };
}

const manifests = ['requirements.txt', 'pyproject.toml', 'Pipfile', 'Pipfile.lock', 'poetry.lock', 'uv.lock', '.python-version'];

async function signature(root: string, name: string, bytes: Buffer, found: Match) {
  const hash = createHash('sha256').update(root).update(name).update(bytes);
  const inputs = [...manifests];
  // Python resolves a package before a same-named .py module. A collision
  // would let the command import a different entry than the one approved.
  if (found.target && !name.endsWith('/__init__.py')) {
    const shadow = join(root, name.slice(0, -3), '__init__.py');
    const exists = await lstat(shadow).catch((err) => {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
    });
    if (exists) throw Error();
  }
  if (name.includes('/')) {
    const parent = name.split('/')[0];
    inputs.push(parent + '/__init__.py', parent + '/requirements.txt', parent + '/pyproject.toml');
  }
  if (found.settings) {
    for (const file of ['__init__.py', 'settings.py', 'urls.py', 'wsgi.py']) inputs.push(found.settings + '/' + file);
  }
  if (found.kind === 'streamlit') inputs.push('.streamlit/config.toml');
  for (const file of inputs) {
    const path = join(root, file);
    const info = await lstat(path).catch((err) => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (!info) {
      if (found.settings && file === found.settings + '/settings.py') throw Error();
      continue;
    }
    if (!info.isFile() || info.nlink !== 1 || await realpath(path) !== path) throw Error();
    hash.update(file).update(await stamp(path));
  }
  return hash.digest('hex');
}

export async function entries(root: string) {
  const result = new Map<Kind, Entry>();
  for (const name of files) {
    const source = await bounded(root, name, 512 * 1024).catch(() => undefined);
    if (!source || source.bytes.includes(0)) continue;
    const found = match(name, source.bytes.toString('utf8'));
    if (!found || result.has(found.kind)) continue;
    try {
      result.set(found.kind, { ...found, name, signature: await signature(root, name, source.bytes, found) });
    } catch {
      result.set(found.kind, { ...found, name, signature: '', unavailable: '请检查项目配置文件是否存在且为项目内的普通文件。' });
    }
  }
  // Do not offer a script fallback to bypass a web framework's launch restrictions.
  if (result.size > 1) result.delete('python');
  return [...result.values()];
}
